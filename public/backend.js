// Única capa que habla con Firebase (Auth + Realtime Database). El resto de la app no importa Firebase.
// Sin DOM: el smoke test la usa desde Node con el paquete npm `firebase`; en el navegador,
// el import map de cada HTML resuelve 'firebase/*' al CDN de gstatic.
import { initializeApp } from 'firebase/app';
import {
  getAuth, connectAuthEmulator, onAuthStateChanged, onIdTokenChanged, signInAnonymously,
  signInWithPopup, signInWithCredential, GoogleAuthProvider, signOut,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, sendEmailVerification, sendPasswordResetEmail, reload,
} from 'firebase/auth';
import {
  getDatabase, connectDatabaseEmulator, ref, get, set, update, push, query, orderByChild,
  onValue, onChildAdded, onChildChanged, onDisconnect, serverTimestamp, goOffline, goOnline,
} from 'firebase/database';
import { firebaseConfig, emulatorConfig, EMULATOR_HOSTS, shouldUseEmulator } from './firebase-config.js';
import { normQuestions, normKey, normAnswers } from './quiz.js';

/** Error con un código estable que la interfaz traduce (err.<code> en los diccionarios). */
export class BackendError extends Error {
  constructor(code, cause) {
    super(code);
    this.code = code;
    this.cause = cause;
  }
}

const isDenied = (err) => /permission.?denied/i.test(`${err?.code} ${err?.message}`);
const wrap = (err) => (err instanceof BackendError ? err
  : new BackendError(isDenied(err) ? 'permission' : 'network', err));

/** RTDB no admite undefined: se quitan las claves sin valor. */
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));

function randomCode() {
  const n = globalThis.crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  return String(n).padStart(6, '0');
}

/** Clave de un correo en RTDB: sin mayúsculas y con ',' en lugar de '.' (las reglas hacen lo mismo). */
export const emailKey = (email) => String(email).trim().toLowerCase().replaceAll('.', ',');

/** Contraseña mínima que pide la app (Firebase acepta 6; las reglas no la ven). */
export const MIN_PASSWORD = 8;
export const MAX_FAVORITES = 20;

/** Traduce los errores de Firebase Auth al acceder con correo y contraseña. */
function authError(err) {
  const c = String(err?.code || '');
  if (/invalid-credential|wrong-password|user-not-found|invalid-login/.test(c)) return new BackendError('bad_credentials', err);
  if (/email-already-in-use/.test(c)) return new BackendError('email_in_use', err);
  if (/weak-password|password-does-not-meet/.test(c)) return new BackendError('weak_password', err);
  if (/invalid-email|missing-email/.test(c)) return new BackendError('email_invalid', err);
  if (/too-many-requests/.test(c)) return new BackendError('too_many_attempts', err);
  if (/operation-not-allowed/.test(c)) return new BackendError('password_disabled', err);
  return wrap(err);
}

const normMeta = (id, v) => (v ? { id, ...v, tools: v.tools ? Object.values(v.tools) : [] } : null);

export function createBackend({ emulator = shouldUseEmulator(), name } = {}) {
  const config = emulator ? emulatorConfig : firebaseConfig;
  const app = initializeApp(config, name);
  const auth = getAuth(app);
  const db = getDatabase(app);
  if (emulator) {
    connectAuthEmulator(auth, EMULATOR_HOSTS.auth, { disableWarnings: true });
    connectDatabaseEmulator(db, ...EMULATOR_HOSTS.db);
  }

  // Token de sesión en caché: sendBeacon es síncrono y no puede esperar a getIdToken().
  let idToken = null;
  onIdTokenChanged(auth, async (u) => { idToken = u ? await u.getIdToken() : null; });

  const authReady = new Promise((resolve) => {
    const stop = onAuthStateChanged(auth, (u) => { stop(); resolve(u); });
  });

  // onAuthStateChanged no avisa cuando el usuario verifica su correo: refreshUser() avisa a mano.
  const userListeners = new Set();
  // Enlace de los correos de verificación y de contraseña: volver a la página desde la que se pidió.
  const actionSettings = () => (globalThis.location?.protocol?.startsWith('http') ? { url: globalThis.location.href } : undefined);

  const uidOrThrow = () => {
    const u = auth.currentUser;
    if (!u) throw new BackendError('signed_out');
    return u.uid;
  };

  const be = {
    emulator,
    /** Solo para tests: simula perder y recuperar la conexión. */
    debug: { goOffline: () => goOffline(db), goOnline: () => goOnline(db) },

    // ---------- Sesión ----------
    ready: () => authReady,
    currentUser: () => auth.currentUser,
    onUser(cb) {
      userListeners.add(cb);
      const stop = onAuthStateChanged(auth, cb);
      return () => { userListeners.delete(cb); stop(); };
    },
    /** Profesor = cuenta de Google, o de correo y contraseña con el correo ya verificado. */
    isTeacher: (u = auth.currentUser) => !!u && !u.isAnonymous && (
      u.providerData.some((p) => p.providerId === 'google.com')
      || (u.emailVerified && u.providerData.some((p) => p.providerId === 'password'))),
    /** Cuenta de correo y contraseña a la que le falta verificar el correo. */
    needsVerification: (u = auth.currentUser) => !!u && !u.isAnonymous && !u.emailVerified
      && u.providerData.some((p) => p.providerId === 'password')
      && !u.providerData.some((p) => p.providerId === 'google.com'),
    /** Idioma de los correos que envía Firebase (verificación, contraseña). */
    setAuthLanguage: (code) => { auth.languageCode = code; },

    /** Profesor: ventana de Google. En tests se pasa una credencial (ver googleCredential). */
    async signInTeacher(credential) {
      try {
        const r = credential ? await signInWithCredential(auth, credential) : await signInWithPopup(auth, new GoogleAuthProvider());
        return r.user;
      } catch (err) {
        if (/popup-closed|cancelled-popup/.test(err?.code)) throw new BackendError('popup_closed', err);
        if (/popup-blocked/.test(err?.code)) throw new BackendError('popup_blocked', err);
        throw wrap(err);
      }
    },
    googleCredential: (idTokenJson) => GoogleAuthProvider.credential(idTokenJson),

    /** Profesor con correo y contraseña. No sirve para nada hasta verificar el correo (las reglas lo exigen). */
    async signInWithPassword(email, password) {
      try { return (await signInWithEmailAndPassword(auth, String(email).trim(), password)).user; } catch (err) { throw authError(err); }
    },
    /** Crea la cuenta y envía el correo de verificación. */
    async signUpWithPassword(email, password) {
      if (String(password).length < MIN_PASSWORD) throw new BackendError('weak_password');
      let user;
      try { user = (await createUserWithEmailAndPassword(auth, String(email).trim(), password)).user; } catch (err) { throw authError(err); }
      try { await sendEmailVerification(user, actionSettings()); } catch { /* se puede reenviar desde la pantalla de verificación */ }
      return user;
    },
    async sendVerification() {
      const u = auth.currentUser;
      if (!u) throw new BackendError('signed_out');
      try { await sendEmailVerification(u, actionSettings()); } catch (err) { throw authError(err); }
    },
    /**
     * Correo para elegir contraseña nueva. Si el correo no tiene cuenta, Firebase no lo dice (protección
     * contra la enumeración de correos), así que la interfaz da el mismo mensaje en los dos casos.
     */
    async resetPassword(email) {
      try { await sendPasswordResetEmail(auth, String(email).trim(), actionSettings()); } catch (err) {
        const e = authError(err);
        if (e.code !== 'bad_credentials') throw e;
      }
    },
    /** Vuelve a leer la cuenta (p. ej. tras verificar el correo en otra pestaña) y pide un token nuevo. */
    async refreshUser() {
      const u = auth.currentUser;
      if (!u) return null;
      const wasVerified = u.emailVerified;
      try { await reload(u); } catch (err) { throw wrap(err); }
      if (u.emailVerified !== wasVerified) {
        await u.getIdToken(true); // las reglas leen email_verified del token
        userListeners.forEach((cb) => cb(u));
      }
      return u;
    },

    /** Alumno: sesión anónima. Persiste en IndexedDB, así que sobrevive a recargas. */
    async signInStudent() {
      await authReady;
      if (auth.currentUser) return auth.currentUser;
      try { return (await signInAnonymously(auth)).user; } catch (err) { throw wrap(err); }
    },

    signOut: () => signOut(auth),

    // ---------- Permisos de profesor ----------
    /**
     * Estado de acceso del profesor, en vivo: cb({ admin, approved, request }) cada vez que cambia.
     * request = { email, name, requestedAt } si tiene una solicitud pendiente.
     */
    watchAccess(cb) {
      const u = auth.currentUser;
      if (!u?.email) { cb({ admin: false, approved: false, request: null }); return () => {}; }
      const k = emailKey(u.email);
      const st = { admin: null, approved: null, request: undefined };
      const emit = () => { if (st.admin !== null && st.approved !== null && st.request !== undefined) cb({ ...st, approved: st.admin || st.approved }); };
      const denied = (field, value) => () => { st[field] = value; emit(); };
      const stops = [
        onValue(ref(db, `admins/${k}`), (s) => { st.admin = s.val() === true; emit(); }, denied('admin', false)),
        onValue(ref(db, `allowedTeachers/${k}`), (s) => { st.approved = s.exists(); emit(); }, denied('approved', false)),
        onValue(ref(db, `accessRequests/${u.uid}`), (s) => { st.request = s.val(); emit(); }, denied('request', null)),
      ];
      return () => stops.forEach((stop) => stop());
    },

    requestAccess() {
      const u = auth.currentUser;
      if (!u?.email) throw new BackendError('signed_out');
      return set(ref(db, `accessRequests/${u.uid}`), clean({
        email: u.email, name: (u.displayName || '').slice(0, 120) || undefined, requestedAt: serverTimestamp(),
      })).catch((err) => { throw wrap(err); });
    },

    // ---------- Administración ----------
    /** Solicitudes pendientes y profesores autorizados, en vivo. */
    watchAdmin({ requests, teachers, error }) {
      const fail = (err) => error?.(wrap(err));
      const list = (s) => Object.entries(s.val() || {}).map(([id, v]) => ({ id, ...v }));
      const stops = [
        onValue(ref(db, 'accessRequests'), (s) => requests(list(s).sort((a, b) => a.requestedAt - b.requestedAt)), fail),
        onValue(ref(db, 'allowedTeachers'), (s) => teachers(list(s).sort((a, b) => a.email.localeCompare(b.email))), fail),
      ];
      return () => stops.forEach((stop) => stop());
    },

    /** Autoriza un correo y, si venía de una solicitud, la borra en la misma escritura. */
    approveTeacher(email, requestUid) {
      const clean_ = String(email).trim();
      const paths = {
        [`allowedTeachers/${emailKey(clean_)}`]: { email: clean_, addedAt: serverTimestamp(), addedBy: auth.currentUser?.email || '' },
      };
      if (requestUid) paths[`accessRequests/${requestUid}`] = null;
      return update(ref(db), paths).catch((err) => { throw wrap(err); });
    },
    rejectRequest: (requestUid) => set(ref(db, `accessRequests/${requestUid}`), null).catch((err) => { throw wrap(err); }),
    revokeTeacher: (email) => set(ref(db, `allowedTeachers/${emailKey(email)}`), null).catch((err) => { throw wrap(err); }),

    onServerOffset: (cb) => onValue(ref(db, '.info/serverTimeOffset'), (s) => cb(s.val() || 0)),
    onConnected: (cb) => onValue(ref(db, '.info/connected'), (s) => cb(!!s.val())),

    // ---------- Profesor ----------
    /** Crea el examen con un código libre. Las reglas rechazan la escritura entera si el código está en uso. */
    async createExam({ name, durationMin, tools = [], toleranceMs, alertText, blockExtensions = true }) {
      const owner = uidOrThrow();
      const examId = push(ref(db, 'exams')).key;
      for (let attempt = 0; attempt < 8; attempt++) {
        const code = randomCode();
        const meta = clean({
          name, durationMin, mode: 'pestana', toleranceMs, alertText, code, blockExtensions: !!blockExtensions,
          status: 'waiting', ownerUid: owner, createdAt: serverTimestamp(),
          tools: tools.length ? tools : undefined,
        });
        try {
          await update(ref(db), {
            [`codes/${code}`]: { examId, ownerUid: owner },
            [`exams/${examId}/meta`]: meta,
            [`teachers/${owner}/exams/${examId}`]: { name, code, createdAt: serverTimestamp() },
          });
          return { id: examId, code };
        } catch (err) {
          if (!isDenied(err)) throw wrap(err);
        }
      }
      throw new BackendError('create_failed');
    },

    /**
     * Herramientas favoritas del profesor, en vivo: cb(null) si nunca ha tocado la lista (la interfaz
     * muestra las de por defecto) o cb([{ name, url }]) en orden.
     */
    watchFavorites(cb) {
      return onValue(ref(db, `teachers/${uidOrThrow()}/favorites`), (s) => {
        const v = s.val();
        cb(v === null ? null : v === false ? [] : Object.keys(v).sort((a, b) => a - b).map((k) => v[k]));
      }, () => cb(null));
    },
    /** Guarda la lista entera (máximo 20). Vacía se guarda como false, para no volver a las de por defecto. */
    setFavorites(list) {
      const v = list.length ? Object.fromEntries(list.slice(0, MAX_FAVORITES).map((f, i) => [i, { name: f.name, url: f.url }])) : false;
      return set(ref(db, `teachers/${uidOrThrow()}/favorites`), v).catch((err) => { throw wrap(err); });
    },

    /**
     * Exámenes del profesor con su estado (lo lee de cada examen): primero los que están en espera,
     * luego en marcha y luego finalizados; dentro de cada grupo, los más recientes primero.
     */
    async listMyExams() {
      const s = await get(ref(db, `teachers/${uidOrThrow()}/exams`)).catch((err) => { throw wrap(err); });
      const list = await Promise.all(Object.entries(s.val() || {}).map(async ([id, v]) => {
        const m = (await get(ref(db, `exams/${id}/meta`)).catch(() => null))?.val();
        return { id, ...v, name: m?.name ?? v.name, status: m?.status ?? null };
      }));
      const rank = { waiting: 0, active: 1, finished: 2 };
      return list.sort((a, b) => (rank[a.status] ?? 3) - (rank[b.status] ?? 3) || b.createdAt - a.createdAt);
    },

    /**
     * Suscripción del panel: handlers.meta(exam), student(s), presence(studentId, online), event(ev), error(err).
     * Devuelve una función para cancelarla.
     */
    watchExam(examId, h) {
      const base = `exams/${examId}`;
      const stops = [];
      const fail = (err) => h.error?.(wrap(err));
      stops.push(onValue(ref(db, `${base}/meta`), (s) => h.meta?.(normMeta(examId, s.val())), fail));
      stops.push(onChildAdded(ref(db, `${base}/students`), (s) => {
        h.student?.({ id: s.key, ...s.val() });
        const evRef = query(ref(db, `${base}/events/${s.key}`), orderByChild('ts'));
        stops.push(onChildAdded(evRef, (e) => h.event?.({ id: e.key, studentId: s.key, ...e.val() }), fail));
      }, fail));
      const pres = (s) => h.presence?.(s.key, !!s.val()?.online);
      stops.push(onChildAdded(ref(db, `${base}/presence`), pres, fail));
      stops.push(onChildChanged(ref(db, `${base}/presence`), pres, fail));
      // Extensiones detectadas antes de entrar ({ uid: '<a> <b>' }) y a quién se le deja entrar con ellas ({ uid: true }).
      stops.push(onValue(ref(db, `${base}/extensions`), (s) => h.extensions?.(s.val() || {}), fail));
      stops.push(onValue(ref(db, `${base}/extAllowed`), (s) => h.extAllowed?.(s.val() || {}), fail));
      return () => stops.forEach((stop) => stop());
    },

    startExam: (examId) => update(ref(db, `exams/${examId}/meta`), { status: 'active', startedAt: serverTimestamp() })
      .catch((err) => { throw wrap(err); }),

    /** Cambia la duración (minutos desde el inicio). Se puede hacer en cualquier momento antes de finalizar. */
    setDuration: (examId, durationMin) => update(ref(db, `exams/${examId}/meta`), { durationMin })
      .catch((err) => { throw wrap(err); }),

    /**
     * Cambia la configuración de un examen que aún no ha empezado (las reglas solo lo admiten en espera).
     * El nombre de la lista del profesor se actualiza aparte y sin bloquear: la lista lee el del examen.
     */
    async editExam(examId, { name, durationMin, toleranceMs, alertText, blockExtensions }) {
      await update(ref(db, `exams/${examId}/meta`), clean({ name, durationMin, toleranceMs, alertText, blockExtensions }))
        .catch((err) => { throw wrap(err); });
      update(ref(db, `teachers/${uidOrThrow()}/exams/${examId}`), { name }).catch(() => {});
    },

    // ---------- Preguntas (ver quiz.js) ----------
    /**
     * Guarda preguntas, clave, si se mezcla su orden y si el alumno ve su nota, todo junto. Las reglas
     * solo lo admiten con el examen en espera.
     */
    setQuiz: (examId, { questions, key, shuffle, showGrade, showSolutions }) => update(ref(db, `exams/${examId}`), {
      questions: questions.length ? questions.map(clean) : null,
      key: questions.length ? key.map(clean) : null,
      ...(shuffle === undefined ? {} : { 'meta/shuffle': !!shuffle }),
      ...(showGrade === undefined ? {} : { 'meta/showGrade': !!showGrade }),
      ...(showSolutions === undefined ? {} : { 'meta/showSolutions': !!showSolutions }),
    }).catch((err) => { throw wrap(err); }),

    /**
     * Examen nuevo, en espera y con otro código, con la misma configuración, herramientas y preguntas
     * que otro del profesor. Devuelve { id, code } como createExam.
     */
    async duplicateExam(examId, name) {
      let m;
      try { m = (await get(ref(db, `exams/${examId}/meta`))).val(); } catch (err) { throw wrap(err); }
      if (!m) throw new BackendError('network');
      const created = await be.createExam({
        name, durationMin: m.durationMin, toleranceMs: m.toleranceMs, alertText: m.alertText,
        tools: m.tools ? Object.values(m.tools) : [], blockExtensions: m.blockExtensions === true,
      });
      const quiz = await be.getQuiz(examId);
      if (quiz.questions.length || m.shuffle || m.showGrade || m.showSolutions) {
        await be.setQuiz(created.id, { ...quiz, shuffle: !!m.shuffle, showGrade: !!m.showGrade, showSolutions: !!m.showSolutions });
      }
      return created;
    },

    /** Preguntas y clave: el profesor; el alumno, solo con el examen finalizado y meta.showSolutions. */
    async getQuiz(examId) {
      try {
        const [q, k] = await Promise.all([get(ref(db, `exams/${examId}/questions`)), get(ref(db, `exams/${examId}/key`))]);
        return { questions: normQuestions(q.val()), key: normKey(k.val()) };
      } catch (err) { throw wrap(err); }
    },

    /** Respuestas de todos los alumnos (solo el profesor): { uid: { índice: número } }. */
    async getAnswers(examId) {
      try {
        const s = await get(ref(db, `exams/${examId}/answers`));
        return Object.fromEntries(Object.entries(s.val() || {}).map(([uid, a]) => [uid, normAnswers(a)]));
      } catch (err) { throw wrap(err); }
    },

    /** Respuestas de un alumno (solo el profesor). */
    async getAnswersOf(examId, studentUid) {
      try { return normAnswers((await get(ref(db, `exams/${examId}/answers/${studentUid}`))).val()); } catch (err) { throw wrap(err); }
    },

    // ---------- Nota al alumno (meta.showGrade) ----------
    // La calcula el panel con la clave y guarda solo la puntuación: las soluciones no salen del profesor.
    /** Notas ya guardadas (solo el profesor), en vivo: cb({ uid: { score, total } }). */
    watchGrades: (examId, cb) => onValue(ref(db, `exams/${examId}/grades`), (s) => cb(s.val() || {}), () => {}),
    /** Guarda la nota de un alumno que ya ha entregado (las reglas lo exigen). */
    setGrade: (examId, studentUid, { score, total }) =>
      set(ref(db, `exams/${examId}/grades/${studentUid}`), { score, total }).catch((err) => { throw wrap(err); }),
    /** La nota propia, en vivo (null mientras no esté). Solo si el examen la muestra. */
    watchMyGrade: (examId, cb) =>
      onValue(ref(db, `exams/${examId}/grades/${uidOrThrow()}`), (s) => cb(s.val()), () => {}),

    /** Preguntas para el alumno (las reglas solo se las dejan leer con el examen empezado). */
    watchQuestions: (examId, cb, onError) =>
      onValue(ref(db, `exams/${examId}/questions`), (s) => cb(normQuestions(s.val())), (err) => onError?.(wrap(err))),

    /** Respuestas propias, una vez (para la corrección al finalizar). */
    async getMyAnswers(examId) {
      try { return normAnswers((await get(ref(db, `exams/${examId}/answers/${uidOrThrow()}`))).val()); } catch (err) { throw wrap(err); }
    },
    watchMyAnswers: (examId, cb) =>
      onValue(ref(db, `exams/${examId}/answers/${uidOrThrow()}`), (s) => cb(normAnswers(s.val())), () => {}),

    /**
     * Guarda (o borra, con null) una respuesta. `path` es el índice de la pregunta o, en huecos,
     * 'pregunta/hueco'. Se resuelve cuando el servidor la confirma.
     */
    saveAnswer: (examId, path, value) => set(ref(db, `exams/${examId}/answers/${uidOrThrow()}/${path}`), value)
      .catch((err) => { throw wrap(err); }),

    /** Cambia las herramientas permitidas. Se puede hacer en cualquier momento antes de finalizar. */
    setTools: (examId, tools) => set(ref(db, `exams/${examId}/meta/tools`), tools.length ? tools : null)
      .catch((err) => { throw wrap(err); }),

    finishExam: (examId, code) => update(ref(db), {
      [`exams/${examId}/meta/status`]: 'finished',
      [`exams/${examId}/meta/endedAt`]: serverTimestamp(),
      [`codes/${code}`]: null,
    }).catch((err) => { throw wrap(err); }),

    /** Borra el examen y todos sus registros. El código solo se libera si el examen no había terminado. */
    deleteExam(exam) {
      const owner = uidOrThrow();
      const paths = { [`exams/${exam.id}`]: null, [`teachers/${owner}/exams/${exam.id}`]: null };
      if (exam.status !== 'finished') paths[`codes/${exam.code}`] = null;
      return update(ref(db), paths).catch((err) => { throw wrap(err); });
    },

    // ---------- Alumno ----------
    async joinExam(code, name) {
      const u = await be.signInStudent();
      let examId;
      try {
        const c = await get(ref(db, `codes/${code}`));
        examId = c.exists() ? c.val().examId : null;
      } catch (err) { throw wrap(err); }
      if (!examId) throw new BackendError('code_not_found');

      const mine = await get(ref(db, `exams/${examId}/students/${u.uid}`)).catch(() => null);
      if (mine?.exists()) return { examId, name: mine.val().name, num: mine.val().num }; // ya estaba unido desde este navegador

      // Número de orden: el siguiente a lastNum, escrito junto con la ficha. Las reglas exigen que sea
      // exactamente lastNum + 1, así que si otro alumno se ha unido a la vez, se rechaza y se reintenta.
      const lastRef = ref(db, `exams/${examId}/lastNum`);
      for (let attempt = 0; attempt < 20; attempt++) {
        let last;
        try { last = (await get(lastRef)).val() || 0; } catch (err) { throw wrap(err); }
        const num = last + 1;
        try {
          await update(ref(db, `exams/${examId}`), {
            lastNum: num,
            [`students/${u.uid}`]: { name, code, num, joinedAt: serverTimestamp() },
          });
          return { examId, name, num };
        } catch (err) {
          if (!isDenied(err)) throw wrap(err);
          // Si el contador no ha cambiado, el rechazo no es por coincidir con otro alumno: el examen está cerrado.
          const now = (await get(lastRef).catch(() => null))?.val() || 0;
          if (now === last) throw new BackendError('exam_closed', err);
          await new Promise((r) => setTimeout(r, 30 + Math.random() * 150));
        }
      }
      throw new BackendError('network');
    },

    /** Ficha del alumno en ese examen, o null si no se unió (o el examen ya no existe). */
    async getMyStudent(examId) {
      const u = auth.currentUser;
      if (!u) return null;
      try {
        const s = await get(ref(db, `exams/${examId}/students/${u.uid}`));
        return s.exists() ? s.val() : null;
      } catch (err) {
        if (isDenied(err)) return null;
        throw wrap(err);
      }
    },

    /** Eventos propios del alumno (para mostrarle su tiempo fuera acumulado): cb({ clientId: ev }). */
    watchMyEvents: (examId, cb) =>
      onValue(ref(db, `exams/${examId}/events/${uidOrThrow()}`), (s) => cb(s.val() || {}), () => {}),

    watchMeta: (examId, cb, onError) =>
      onValue(ref(db, `exams/${examId}/meta`), (s) => cb(normMeta(examId, s.val())), (err) => onError?.(wrap(err))),

    /** Escribe un evento. La promesa se resuelve cuando el servidor lo confirma (puede tardar si no hay red). */
    // ---------- Extensiones en la página antes de entrar (meta.blockExtensions) ----------
    /** El alumno dice qué extensiones tiene metidas en la página ('<a> <b>'), o null si ya no hay ninguna. */
    reportExtensions: (examId, what) =>
      set(ref(db, `exams/${examId}/extensions/${uidOrThrow()}`), what ? String(what).slice(0, 300) : null)
        .catch((err) => { throw wrap(err); }),
    /** El alumno: si el profesor le deja entrar con extensiones, en vivo. */
    watchExtAllowed: (examId, cb) =>
      onValue(ref(db, `exams/${examId}/extAllowed/${uidOrThrow()}`), (s) => cb(s.val() === true), () => {}),
    /** El profesor deja entrar a un alumno aunque tenga extensiones. */
    allowExtensions: (examId, studentUid) => set(ref(db, `exams/${examId}/extAllowed/${studentUid}`), true)
      .catch((err) => { throw wrap(err); }),

    sendEvent(examId, { clientId, ...ev }) {
      return set(ref(db, `exams/${examId}/events/${uidOrThrow()}/${clientId}`), { ...clean(ev), ts: serverTimestamp() })
        .catch((err) => { throw wrap(err); });
    },

    /**
     * El alumno termina su examen: registra 'exam_submit' y la hora de entrega en una sola escritura.
     * A partir de ahí las reglas rechazan cualquier otro evento suyo.
     */
    submitExam(examId, { clientId, clientTs }) {
      const me = uidOrThrow();
      return update(ref(db), {
        [`exams/${examId}/events/${me}/${clientId}`]: clean({ type: 'exam_submit', clientTs, ts: serverTimestamp() }),
        [`exams/${examId}/submitted/${me}`]: serverTimestamp(),
      }).catch((err) => { throw wrap(err); });
    },

    /**
     * El alumno entrega las preguntas sin terminar el examen: 'quiz_submit' y la hora, en una sola escritura.
     * Desde ahí las reglas no le dejan cambiar respuestas; sigue en el examen y supervisado.
     */
    submitQuiz(examId, { clientId, clientTs }) {
      const me = uidOrThrow();
      return update(ref(db), {
        [`exams/${examId}/events/${me}/${clientId}`]: clean({ type: 'quiz_submit', clientTs, ts: serverTimestamp() }),
        [`exams/${examId}/quizSubmitted/${me}`]: serverTimestamp(),
      }).catch((err) => { throw wrap(err); });
    },
    /** Hora a la que el alumno entregó las preguntas (null si no), en vivo. */
    watchMyQuizSubmitted: (examId, cb) =>
      onValue(ref(db, `exams/${examId}/quizSubmitted/${uidOrThrow()}`), (s) => cb(s.val()), () => {}),

    /** Hora de entrega del alumno en ese examen, o null si no ha terminado. */
    async getMySubmission(examId) {
      const u = auth.currentUser;
      if (!u) return null;
      try { return (await get(ref(db, `exams/${examId}/submitted/${u.uid}`))).val(); } catch { return null; }
    },

    /** URL REST para registrar un evento sin el SDK (sendBeacon al cerrar la página). */
    eventRestUrl(examId) {
      const u = auth.currentUser;
      if (!u || !idToken) return null;
      const url = new URL(config.databaseURL);
      url.pathname = `/exams/${examId}/events/${u.uid}.json`;
      url.searchParams.set('auth', idToken);
      return url.href;
    },
    restEventBody: (ev) => JSON.stringify({ ...clean(ev), ts: { '.sv': 'timestamp' } }),

    /**
     * Presencia del alumno: online mientras haya conexión; al perderla, el servidor marca offline y,
     * con el examen en curso, registra 'disconnected'. Al recuperarla se registra 'reconnected'.
     */
    presence(examId, { clientTs = () => Date.now(), newId }) {
      const me = uidOrThrow();
      const presRef = ref(db, `exams/${examId}/presence/${me}`);
      let active = false;
      let connectedBefore = false;
      let armed = null;

      async function armDisconnect() {
        if (!active) return;
        armed = onDisconnect(ref(db, `exams/${examId}/events/${me}/${newId()}`));
        await armed.set({ type: 'disconnected', ts: serverTimestamp() }).catch(() => { armed = null; });
      }

      const stop = onValue(ref(db, '.info/connected'), async (s) => {
        if (!s.val()) return;
        try {
          await onDisconnect(presRef).set({ online: false, changedAt: serverTimestamp() });
          await set(presRef, { online: true, changedAt: serverTimestamp() });
        } catch { /* sin permiso: el examen ya no existe */ }
        if (connectedBefore && active) {
          be.sendEvent(examId, { clientId: newId(), type: 'reconnected', clientTs: clientTs() }).catch(() => {});
        }
        connectedBefore = true;
        armDisconnect();
      });

      return {
        setActive(on) {
          if (on === active) return;
          active = on;
          if (on && connectedBefore) armDisconnect();
          if (!on) { armed?.cancel().catch(() => {}); armed = null; }
        },
        stop() {
          stop();
          armed?.cancel().catch(() => {});
          onDisconnect(presRef).cancel().catch(() => {});
          set(presRef, { online: false, changedAt: serverTimestamp() }).catch(() => {});
        },
      };
    },
  };
  return be;
}
