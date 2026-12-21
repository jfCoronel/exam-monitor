// Test de extremo a extremo sin navegador: profesor y alumnos simulados con el mismo backend.js que usa
// la app, contra los emuladores de Auth y RTDB. Ejecutar con `npm run smoke`.
import { createBackend } from '../public/backend.js';
import { isInfraction } from '../public/common.js';
import { variantOf, gradeStudent, splitGaps } from '../public/quiz.js';
import { seedEmulator } from './seed-emulator.js';

let failed = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK  ' : 'FALLA'} ${msg}`); if (!cond) failed++; };
const rejects = async (p, code) => { try { await p; return false; } catch (err) { return !code || err.code === code; } };
async function waitFor(pred, ms = 5000) {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (pred()) return true; await new Promise((r) => setTimeout(r, 50)); }
  return false;
}
let n = 0;
const id = () => `c${Date.now()}${n++}`;

const signIn = async (be, sub, email) => be.signInTeacher(be.googleCredential(JSON.stringify({ sub, email, email_verified: true })));
const EXAM_INPUT = { name: 'Termodinámica', durationMin: 90, toleranceMs: 3000, alertText: 'Registrado.',
  tools: [{ name: 'fProperties', url: 'https://fproperties.jfcoronel.org/' }] };
await seedEmulator({ admins: ['admin@us.es'], teachers: ['maria.pw@us.es'] });

// ---------- Permisos: solicitar y aprobar ----------
const prof = createBackend({ emulator: true, name: 'prof' });
await signIn(prof, 'prof-1', 'jose.prof@us.es');
ok(prof.isTeacher(), 'el profesor entra con Google');
let access = null;
prof.watchAccess((st) => { access = st; });
ok(await waitFor(() => access && !access.approved && !access.admin && access.request === null), 'sin autorizar y sin solicitud');
ok(await rejects(prof.createExam(EXAM_INPUT), 'create_failed'), 'sin autorizar no puede crear exámenes');
await prof.requestAccess();
ok(await waitFor(() => access?.request?.email === 'jose.prof@us.es'), 'solicita acceso');

const admin = createBackend({ emulator: true, name: 'admin' });
await signIn(admin, 'admin-1', 'admin@us.es');
let adminAccess = null, pending = [], allowed = [];
admin.watchAccess((st) => { adminAccess = st; });
ok(await waitFor(() => adminAccess?.admin === true), 'la administradora se reconoce como tal');
admin.watchAdmin({ requests: (l) => { pending = l; }, teachers: (l) => { allowed = l; } });
ok(await waitFor(() => pending.some((r) => r.email === 'jose.prof@us.es')), 'la administradora ve la solicitud');
await admin.approveTeacher('jose.prof@us.es', pending.find((r) => r.email === 'jose.prof@us.es').id);
ok(await waitFor(() => access?.approved === true && access.request === null), 'aprobado: el profesor lo ve en vivo');
ok(await waitFor(() => pending.length === 0 && allowed.some((p) => p.email === 'jose.prof@us.es')), 'la solicitud pasa a la lista de autorizados');

// ---------- Profesor ----------

ok(await rejects(prof.createExam({ name: 'X', durationMin: 60, toleranceMs: 0, alertText: 'a',
  tools: [{ name: 'x', url: 'javascript:alert(1)' }] })), 'rechaza URLs no http(s)');

const exam = await prof.createExam(EXAM_INPUT);
ok(/^\d{6}$/.test(exam.code), `crea examen con código de 6 cifras (${exam.code})`);
ok((await prof.listMyExams()).some((e) => e.id === exam.id), 'aparece en "mis exámenes"');

const seen = { meta: null, students: new Map(), online: new Map(), events: [] };
prof.watchExam(exam.id, {
  meta: (m) => { seen.meta = m; },
  student: (s) => seen.students.set(s.id, s),
  presence: (sid, on) => seen.online.set(sid, on),
  event: (e) => seen.events.push(e),
  extensions: (m) => { seen.ext = m; },
  extAllowed: (m) => { seen.allowed = m; },
});
ok(await waitFor(() => seen.meta?.status === 'waiting'), 'el panel recibe el examen en espera');
ok(seen.meta.blockExtensions === true, 'un examen nuevo no deja entrar con extensiones (por defecto)');
ok((await prof.listMyExams()).find((e) => e.id === exam.id)?.status === 'waiting', 'la lista del profesor lo muestra en espera');
await prof.editExam(exam.id, { name: 'Termodinámica (editado)', durationMin: 80, toleranceMs: 5000, alertText: 'Editado.' });
ok(await waitFor(() => seen.meta?.name === 'Termodinámica (editado)' && seen.meta.toleranceMs === 5000 && seen.meta.durationMin === 80),
  'en espera, el profesor edita nombre, duración, tolerancia y aviso');
ok((await prof.listMyExams()).find((e) => e.id === exam.id)?.name === 'Termodinámica (editado)',
  'la lista muestra el nombre nuevo');
await prof.editExam(exam.id, EXAM_INPUT); // vuelve a la configuración de partida para el resto de la prueba

// ---------- Alumno ----------
const al = createBackend({ emulator: true, name: 'al1' });
const wrong = exam.code === '000000' ? '000001' : '000000';
ok(await rejects(al.joinExam(wrong, 'Ana'), 'code_not_found'), 'código incorrecto: no hay examen');
const joined = await al.joinExam(exam.code, 'Ana López');
ok(joined.examId === exam.id, 'el alumno se une');
ok(joined.num === 1, `el primero en unirse recibe el número 1 (recibió ${joined.num})`);
const alUid = al.currentUser().uid;

// Extensión en la sala de espera: el alumno la cuenta, el panel la ve y el profesor le deja entrar.
let alAllowed = null;
const stopAllowed = al.watchExtAllowed(exam.id, (v) => { alAllowed = v; });
await al.reportExtensions(exam.id, '<chatgpt-sidebar>');
ok(await waitFor(() => seen.ext?.[alUid] === '<chatgpt-sidebar>'), 'el panel ve la extensión del alumno en la sala de espera');
await prof.allowExtensions(exam.id, alUid);
ok(await waitFor(() => alAllowed === true && seen.allowed?.[alUid] === true), '«Dejar entrar»: el alumno y el panel lo reciben');
await al.reportExtensions(exam.id, null);
ok(await waitFor(() => !seen.ext?.[alUid]), 'al desactivarla, desaparece del panel');
stopAllowed();
ok(await waitFor(() => seen.students.get(alUid)?.name === 'Ana López'), 'el panel ve al alumno unirse');
const again = await al.joinExam(exam.code, 'Otro nombre');
ok(again.name === 'Ana López' && again.num === 1, 'unirse otra vez desde el mismo navegador no duplica ni cambia el número');
ok(await waitFor(() => seen.students.get(alUid)?.num === 1), 'el panel ve el número del alumno');

// Varios alumnos a la vez: números distintos y consecutivos, sin huecos.
const crowd = Array.from({ length: 8 }, (_, i) => createBackend({ emulator: true, name: `crowd${i}` }));
const nums = (await Promise.all(crowd.map((b, i) => b.joinExam(exam.code, `Alumno ${i}`)))).map((r) => r.num).sort((a, b) => a - b);
ok(nums.join() === '2,3,4,5,6,7,8,9', `8 alumnos a la vez reciben los números 2 a 9 (${nums.join(', ')})`);

let alMeta = null;
al.watchMeta(exam.id, (m) => { alMeta = m; });
const pres = al.presence(exam.id, { newId: id });
ok(await waitFor(() => seen.online.get(alUid) === true), 'presencia online en el panel');
ok(await waitFor(() => alMeta?.tools?.[0]?.name === 'fProperties'), 'el alumno lee la configuración y las herramientas');

ok(await rejects(al.sendEvent(exam.id, { clientId: id(), type: 'exam_enter' }), 'permission'), 'no registra eventos antes de iniciar');

// ---------- Duración ----------
await prof.setDuration(exam.id, 120);
ok(await waitFor(() => alMeta?.durationMin === 120), 'el profesor cambia la duración y el alumno la recibe');

// ---------- Preguntas (en espera) ----------
const GAP = splitGaps('El fluido es [[agua; H2O]] y {m} kg ocupan [[= m/1000]] m³.');
const QUIZ = {
  questions: [
    { type: 'num', text: 'Aire a {P} kPa en {V} m³', points: 2, unit: 'kg', vars: [{ name: 'P', min: 100, max: 300, step: 10 }, { name: 'V', list: [0.5, 1, 2] }] },
    { type: 'mc', text: '¿Unidad de la entalpía específica?', points: 1, options: ['kJ/kg', 'kJ', 'kW'] },
    { type: 'gap', text: GAP.text, points: 2, vars: [{ name: 'm', min: 1, max: 5, step: 1 }] },
  ],
  key: [{ formula: 'P*V/(0.287*293.15)', tol: 1 }, { correct: 0 }, { tol: 1, gaps: GAP.gaps }],
  shuffle: true,
  showGrade: true,
  showSolutions: true,
};
await prof.setQuiz(exam.id, QUIZ);
const q0 = await prof.getQuiz(exam.id);
ok(q0.questions.length === 3 && q0.questions[0].vars[1].list.length === 3 && q0.key[0].tol === 1
  && q0.key[2].gaps[0].answers[1] === 'H2O' && q0.key[2].gaps[1].formula === 'm/1000', 'el profesor guarda y relee preguntas y clave (con huecos)');
ok(await waitFor(() => alMeta?.shuffle === true), 'orden mezclado: el alumno lo recibe en la configuración');
ok(await waitFor(() => alMeta?.showGrade === true), 'mostrar la nota: el alumno lo recibe en la configuración');
// Duplicar: mismo examen y mismas preguntas, otro código, en espera.
const copy = await prof.duplicateExam(exam.id, 'Copia smoke');
const copyQuiz = await prof.getQuiz(copy.id);
let copyMeta = null;
const stopCopy = prof.watchMeta(copy.id, (m) => { copyMeta = m; });
ok(await waitFor(() => copyMeta?.showGrade === true && copyMeta.shuffle === true && copyMeta.showSolutions === true && copyMeta.blockExtensions === true),
  'duplicar copia también «mezclar», «mostrar la nota» y «mostrar la corrección»');
stopCopy();
ok(copy.code !== exam.code && copyQuiz.questions.length === 3 && copyQuiz.key[2].gaps.length === 2, 'duplicar copia configuración y preguntas con otro código');
await prof.deleteExam({ id: copy.id, code: copy.code, status: 'waiting' });
let alQs = null, qErr = null;
const stopQs = al.watchQuestions(exam.id, (l) => { alQs = l; }, (e) => { qErr = e; });
ok(await waitFor(() => qErr?.code === 'permission'), 'en la sala de espera el alumno no ve las preguntas');
stopQs();
ok(await rejects(al.saveAnswer(exam.id, 0, 1)), 'en espera el alumno no puede responder');

// ---------- Examen en curso ----------
await prof.startExam(exam.id);
ok(await rejects(prof.setQuiz(exam.id, QUIZ)), 'empezado, el profesor ya no cambia las preguntas');
al.watchQuestions(exam.id, (l) => { alQs = l; });
ok(await waitFor(() => alQs?.length === 3), 'empezado, el alumno recibe las preguntas');
ok(await rejects(al.getQuiz(exam.id)), 'el alumno no puede leer la clave');
const { values } = variantOf(alQs[0], exam.id, alUid, 0);
const mine = values.P * values.V / (0.287 * 293.15);
await al.saveAnswer(exam.id, 0, Number(mine.toPrecision(4)));
await al.saveAnswer(exam.id, 1, 1);
await al.saveAnswer(exam.id, 1, 0); // cambia de opinión
const m3 = variantOf(alQs[2], exam.id, alUid, 2).values.m;
await al.saveAnswer(exam.id, '2/0', 'Água'); // sin distinguir mayúsculas ni tildes
await al.saveAnswer(exam.id, '2/1', String(m3 / 1000).replace('.', ','));
let alAns = null;
al.watchMyAnswers(exam.id, (a) => { alAns = a; });
ok(await waitFor(() => alAns?.[1] === 0), 'el alumno guarda y cambia sus respuestas');
const g = gradeStudent(q0.questions, q0.key, (await prof.getAnswers(exam.id))[alUid], exam.id, alUid);
ok(g.score === 5 && g.total === 5, `el panel corrige con los datos del alumno, huecos incluidos (${g.score}/${g.total})`);
let alQsub = null;
al.watchMyQuizSubmitted(exam.id, (ts) => { alQsub = ts; });
await al.submitQuiz(exam.id, { clientId: id(), clientTs: Date.now() });
ok(await waitFor(() => alQsub > 0), 'el alumno entrega las preguntas sin terminar el examen');
ok(await rejects(al.saveAnswer(exam.id, 0, 1)), 'entregadas, ya no cambia sus respuestas');
ok(await rejects(al.submitQuiz(exam.id, { clientId: id(), clientTs: Date.now() })), 'las preguntas se entregan una sola vez');
ok(await waitFor(() => seen.events.some((e) => e.studentId === alUid && e.type === 'quiz_submit')), 'el panel recibe la entrega de las preguntas');
// Nota al alumno: el panel corrige y guarda solo la puntuación; el alumno la lee, no la clave.
let alGrade = null;
al.watchMyGrade(exam.id, (gr) => { alGrade = gr; });
const g2 = gradeStudent(q0.questions, q0.key, await prof.getAnswersOf(exam.id, alUid), exam.id, alUid);
await prof.setGrade(exam.id, alUid, { score: g2.score, total: g2.total });
ok(await waitFor(() => alGrade?.score === 5 && alGrade.total === 5), 'el alumno recibe su nota tras entregar');
ok(await rejects(al.setGrade(exam.id, alUid, { score: 5, total: 5 })), 'el alumno no puede ponerse la nota');
let grades = null;
prof.watchGrades(exam.id, (gs) => { grades = gs; });
ok(await waitFor(() => grades?.[alUid]?.score === 5), 'el panel ve las notas guardadas');
ok(await rejects(prof.editExam(exam.id, { ...EXAM_INPUT, name: 'Tarde' })), 'empezado, ya no se puede editar la configuración');
ok(await waitFor(() => alMeta?.status === 'active' && alMeta.startedAt > 0), 'el alumno recibe el inicio del examen');

// ---------- Herramientas durante el examen ----------
const PS = { name: 'pSolver', url: 'https://psolver.jfcoronel.org/' };
await prof.setTools(exam.id, [...EXAM_INPUT.tools, PS]);
ok(await waitFor(() => alMeta?.tools?.length === 2 && alMeta.tools[1].name === 'pSolver'), 'el profesor añade una herramienta y el alumno la recibe');
await prof.setTools(exam.id, [PS]);
ok(await waitFor(() => alMeta?.tools?.length === 1 && alMeta.tools[0].name === 'pSolver'), 'el profesor quita una herramienta');
await prof.setTools(exam.id, []);
ok(await waitFor(() => alMeta?.tools?.length === 0), 'y puede dejar el examen sin herramientas');
await prof.setTools(exam.id, EXAM_INPUT.tools);
ok(await waitFor(() => alMeta?.tools?.[0]?.name === 'fProperties'), 'y volver a ponerlas');
ok(await rejects(al.setTools(exam.id, [PS])), 'el alumno no puede cambiar las herramientas');
pres.setActive(true);

const now = Date.now();
const dup = id();
await al.sendEvent(exam.id, { clientId: id(), type: 'exam_enter', clientTs: now });
await al.sendEvent(exam.id, { clientId: dup, type: 'away_start', reason: 'hidden', clientTs: now + 1 });
await al.sendEvent(exam.id, { clientId: id(), type: 'away_end', reason: 'hidden', durationMs: 1000, clientTs: now + 2 });
await al.sendEvent(exam.id, { clientId: id(), type: 'away_start', reason: 'blur', clientTs: now + 3 });
await al.sendEvent(exam.id, { clientId: id(), type: 'away_end', reason: 'blur', durationMs: 8000, clientTs: now + 4 });
ok(await rejects(al.sendEvent(exam.id, { clientId: dup, type: 'away_start' })), 'un reenvío con el mismo clientId no duplica');
ok(await rejects(al.sendEvent(exam.id, { clientId: id(), type: 'hack' })), 'rechaza tipos de evento no válidos');
ok(await waitFor(() => seen.events.length === 6), `el panel recibe 6 eventos, con la entrega de preguntas (recibió ${seen.events.length})`);

const ends = seen.events.filter((e) => e.type === 'away_end');
ok(!isInfraction(ends.find((e) => e.durationMs === 1000), seen.meta), '1 s fuera con tolerancia 3 s: no es incidencia');
ok(isInfraction(ends.find((e) => e.durationMs === 8000), seen.meta), '8 s fuera: sí es incidencia');
ok(seen.events.every((e) => e.ts > 0 && e.studentId === alUid), 'cada evento lleva hora del servidor y alumno');

// Cierre de página: sendBeacon a la API REST (aquí con fetch, que es lo que hace el navegador por debajo).
ok(await waitFor(() => !!al.eventRestUrl(exam.id)), 'hay token para la API REST');
const r = await fetch(al.eventRestUrl(exam.id), { method: 'POST', body: al.restEventBody({ type: 'page_leave', clientTs: Date.now() }) });
ok(r.ok, `la API REST acepta page_leave (HTTP ${r.status})`);
ok(await waitFor(() => seen.events.some((e) => e.type === 'page_leave' && isInfraction(e, seen.meta))), 'page_leave llega al panel como incidencia');

// Pérdida de conexión: el servidor marca offline y registra 'disconnected'; al volver, 'reconnected'.
al.debug.goOffline();
ok(await waitFor(() => seen.online.get(alUid) === false), 'desconexión: presencia offline');
ok(await waitFor(() => seen.events.some((e) => e.type === 'disconnected')), 'desconexión registrada por el servidor');
al.debug.goOnline();
ok(await waitFor(() => seen.online.get(alUid) === true), 'reconexión: presencia online');
ok(await waitFor(() => seen.events.some((e) => e.type === 'reconnected')), 'reconexión registrada');

// Una extensión mete su chat en la página: elemento ajeno, con su descripción, en ámbar (no es incidencia).
await al.sendEvent(exam.id, { clientId: id(), type: 'foreign_element', what: '<sider-root>', clientTs: Date.now() });
ok(await waitFor(() => seen.events.some((e) => e.type === 'foreign_element' && e.what === '<sider-root>' && !isInfraction(e, seen.meta))),
  'elemento ajeno: llega al panel con su descripción y no es incidencia');

// ---------- El alumno termina su examen ----------
pres.setActive(false);
await al.submitExam(exam.id, { clientId: id(), clientTs: Date.now() });
ok(await waitFor(() => seen.events.some((e) => e.type === 'exam_submit' && e.studentId === alUid)), 'el panel recibe que el alumno ha terminado');
ok((await al.getMySubmission(exam.id)) > 0, 'la entrega queda guardada (sobrevive a una recarga)');
ok(await rejects(al.sendEvent(exam.id, { clientId: id(), type: 'away_start' }), 'permission'), 'tras terminar no registra más eventos');
ok(await rejects(al.submitExam(exam.id, { clientId: id(), clientTs: Date.now() })), 'no puede terminar dos veces');

// ---------- Otro profesor ----------
const intruso = createBackend({ emulator: true, name: 'otro' });
await signIn(intruso, 'prof-2', 'otro@us.es');
let denied = false;
intruso.watchExam(exam.id, { error: () => { denied = true; } });
ok(await waitFor(() => denied), 'otro profesor no puede ver el panel');
ok(await rejects(intruso.finishExam(exam.id, exam.code)), 'otro profesor no puede finalizar el examen');

// ---------- Fin ----------
await prof.finishExam(exam.id, exam.code);
ok(await rejects(crowd[0].saveAnswer(exam.id, 0, 1)), 'con el examen finalizado no se puede responder');
ok(await waitFor(() => alMeta?.status === 'finished'), 'el alumno recibe el fin del examen');
// Corrección al finalizar (meta.showSolutions): el alumno lee la clave y se corrige con sus datos.
const alQuiz = await al.getQuiz(exam.id);
const alG = gradeStudent(alQuiz.questions, alQuiz.key, await al.getMyAnswers(exam.id), exam.id, alUid);
ok(alQuiz.key.length === 3 && alG.score === 5, `finalizado, el alumno ve su corrección (${alG.score}/${alG.total})`);
ok(await rejects(prof.setDuration(exam.id, 30)), 'con el examen finalizado no se cambia la duración');
ok(await rejects(prof.setTools(exam.id, [PS])), 'ni las herramientas');
ok(await rejects(al.sendEvent(exam.id, { clientId: id(), type: 'away_start' })), 'no registra eventos con el examen finalizado');
const al2 = createBackend({ emulator: true, name: 'al2' });
ok(await rejects(al2.joinExam(exam.code, 'Luis')), 'no se puede unir a un examen finalizado');

await prof.deleteExam({ ...seen.meta });
ok(await waitFor(() => seen.meta === null), 'el profesor borra el examen');
ok(!(await prof.listMyExams()).some((e) => e.id === exam.id), 'desaparece de "mis exámenes"');

// ---------- Retirar el permiso ----------
await admin.revokeTeacher('jose.prof@us.es');
ok(await waitFor(() => access?.approved === false), 'retirado: el profesor lo ve en vivo');
ok(await rejects(prof.createExam(EXAM_INPUT), 'create_failed'), 'sin permiso ya no crea exámenes');

// ---------- Profesor con correo y contraseña ----------
const pw = createBackend({ emulator: true, name: 'pw' });
ok(await rejects(pw.signUpWithPassword('maria.pw@us.es', '1234567'), 'weak_password'), 'contraseña corta: weak_password');
await pw.signUpWithPassword('maria.pw@us.es', 'contraseña-larga');
ok(pw.needsVerification() && !pw.isTeacher(), 'cuenta creada: falta verificar el correo');
ok(await rejects(pw.createExam(EXAM_INPUT), 'create_failed'), 'sin verificar no crea exámenes aunque esté autorizada');
// El emulador de Auth guarda los correos de verificación: se abre el enlace como haría la profesora.
const { oobCodes } = await (await fetch('http://127.0.0.1:9099/emulator/v1/projects/demo-foco/oobCodes')).json();
const link = oobCodes.filter((c) => c.email === 'maria.pw@us.es' && c.requestType === 'VERIFY_EMAIL').at(-1)?.oobLink;
ok(!!link, 'se ha enviado el correo de verificación');
await fetch(link);
let notified = null;
pw.onUser((u) => { notified = u; });
await pw.refreshUser();
ok(pw.isTeacher() && !pw.needsVerification(), 'tras abrir el enlace ya es profesora');
ok(await waitFor(() => notified?.emailVerified === true), 'refreshUser avisa a las páginas abiertas');
let favs;
const stopFavs = pw.watchFavorites((l) => { favs = l; });
ok(await waitFor(() => favs === null), 'favoritas: sin tocar, null (la interfaz muestra las de por defecto)');
await pw.setFavorites([{ name: 'pSolver', url: 'https://psolver.jfcoronel.org/' }, { name: 'fProperties', url: 'https://fproperties.jfcoronel.org/' }]);
ok(await waitFor(() => favs?.length === 2 && favs[0].name === 'pSolver'), 'favoritas: se guardan en orden');
await pw.setFavorites([]);
ok(await waitFor(() => Array.isArray(favs) && favs.length === 0), 'favoritas: la lista vacía se queda vacía');
stopFavs();
const pwExam = await pw.createExam(EXAM_INPUT);
ok(!!pwExam.code, 'verificada y autorizada: crea el examen');
await pw.deleteExam({ id: pwExam.id, code: pwExam.code, status: 'waiting' });
await pw.signOut();
ok(await rejects(pw.signInWithPassword('maria.pw@us.es', 'otra-cosa'), 'bad_credentials'), 'contraseña incorrecta: bad_credentials');
ok(await rejects(pw.signUpWithPassword('maria.pw@us.es', 'contraseña-larga'), 'email_in_use'), 'el correo ya tiene cuenta: email_in_use');
await pw.signInWithPassword('maria.pw@us.es', 'contraseña-larga');
ok(pw.isTeacher(), 'vuelve a entrar con su contraseña');
ok(!(await rejects(pw.resetPassword('nadie@us.es'))), 'restablecer un correo sin cuenta no lo revela');

console.log(failed ? `\n${failed} fallo(s)` : '\nTodo correcto');
process.exit(failed ? 1 : 0);
