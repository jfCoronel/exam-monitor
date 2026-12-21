// Tests de las reglas de seguridad de RTDB. Se ejecutan contra el emulador: `npm run test:rules`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';

const TS = { '.sv': 'timestamp' };
const EXAM = 'exam1';
const CODE = '123456';

let env;
const emailOf = (uid) => `${uid}@us.es`;
const key = (email) => email.toLowerCase().replaceAll('.', ',');
const google = (uid, email = emailOf(uid), verified = true) => env.authenticatedContext(uid, {
  email, email_verified: verified, firebase: { sign_in_provider: 'google.com' },
}).database();
const password = (uid, email = emailOf(uid), verified = true) => env.authenticatedContext(uid, {
  email, email_verified: verified, firebase: { sign_in_provider: 'password' },
}).database();
const otherProvider = (uid, email = emailOf(uid)) => env.authenticatedContext(uid, {
  email, email_verified: true, firebase: { sign_in_provider: 'github.com' },
}).database();
const anon = (uid) => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'anonymous' } }).database();

const meta = (overrides = {}) => ({
  name: 'Termodinámica, parcial 1', durationMin: 90, mode: 'pestana', toleranceMs: 3000,
  alertText: 'Queda registrado.', status: 'waiting', code: CODE, ownerUid: 'prof', createdAt: TS,
  tools: [{ name: 'fProperties', url: 'https://fproperties.jfcoronel.org/' }],
  ...overrides,
});
const createExam = (db, { examId = EXAM, code = CODE, owner = 'prof', m = {} } = {}) => db.ref().update({
  [`codes/${code}`]: { examId, ownerUid: owner },
  [`exams/${examId}/meta`]: meta({ code, ownerUid: owner, ...m }),
  [`teachers/${owner}/exams/${examId}`]: { name: 'Termodinámica', code, createdAt: Date.now() },
});
/** Se une con el siguiente número de orden (o con `num`, para probar números incorrectos). */
const join = async (uid, { code = CODE, examId = EXAM, num } = {}) => {
  const db = anon(uid);
  const n = num ?? ((await db.ref(`exams/${examId}/lastNum`).get()).val() || 0) + 1;
  return db.ref(`exams/${examId}`).update({ lastNum: n, [`students/${uid}`]: { name: 'Ana López', code, num: n, joinedAt: TS } });
};
const event = (uid, clientId, data, examId = EXAM) =>
  anon(uid).ref(`exams/${examId}/events/${uid}/${clientId}`).set({ ts: TS, clientTs: Date.now(), ...data });
const setStatus = (db, status, extra = {}, examId = EXAM) =>
  db.ref(`exams/${examId}/meta`).update({ status, ...extra });

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-foco',
    database: { rules: readFileSync(new URL('../database.rules.json', import.meta.url), 'utf8'), host: '127.0.0.1', port: 9000 },
  });
});
after(() => env?.cleanup());

/** Vacía la base y deja como administradora a 'admin' y como profesores autorizados a 'prof' y 'otro'. */
async function reset({ allowed = ['prof', 'otro'] } = {}) {
  await env.clearDatabase();
  await env.withSecurityRulesDisabled((ctx) => ctx.database().ref().update({
    [`admins/${key(emailOf('admin'))}`]: true,
    ...Object.fromEntries(allowed.map((u) => [`allowedTeachers/${key(emailOf(u))}`, { email: emailOf(u), addedAt: 1 }])),
  }));
}

test('crear examen', async (t) => {
  await reset();
  await t.test('un alumno anónimo no puede crear exámenes', () => assertFails(createExam(anon('prof'))));
  await t.test('rechaza URLs de herramienta que no son http(s)', () =>
    assertFails(createExam(google('prof'), { m: { tools: [{ name: 'x', url: 'javascript:alert(1)' }] } })));
  await t.test('rechaza el modo ventana (retirado)', () => assertFails(createExam(google('prof'), { m: { mode: 'ventana' } })));
  await t.test('rechaza duración fuera de rango', () => assertFails(createExam(google('prof'), { m: { durationMin: 0 } })));
  await t.test('rechaza un examen que no empieza en espera', () => assertFails(createExam(google('prof'), { m: { status: 'active' } })));
  await t.test('no se puede crear a nombre de otro profesor', () =>
    assertFails(google('prof').ref(`exams/${EXAM}/meta`).set(meta({ ownerUid: 'otro' }))));
  await t.test('el profesor crea el examen', () => assertSucceeds(createExam(google('prof'))));
  await t.test('otro profesor no puede reutilizar un código abierto', () =>
    assertFails(createExam(google('otro'), { examId: 'exam2', owner: 'otro' })));
  await t.test('otro profesor no puede sobrescribir el examen', () =>
    assertFails(google('otro').ref(`exams/${EXAM}/meta`).set(meta({ ownerUid: 'otro' }))));
  const edit = (db, v) => db.ref(`exams/${EXAM}/meta`).update(v);
  await t.test('en espera, el profesor cambia nombre, tolerancia y aviso', () =>
    assertSucceeds(edit(google('prof'), { name: 'Termodinámica, parcial 2', toleranceMs: 10000, alertText: 'Otro aviso.' })));
  await t.test('en espera, otro profesor no puede cambiarlos', () =>
    assertFails(edit(google('otro'), { name: 'Mío' })));
  await t.test('en espera, se siguen validando los valores', async () => {
    await assertFails(edit(google('prof'), { name: '' }));
    await assertFails(edit(google('prof'), { toleranceMs: 60001 }));
    await assertFails(edit(google('prof'), { alertText: 'x'.repeat(301) }));
  });
  await t.test('el código y el modo no se pueden cambiar nunca', async () => {
    await assertFails(edit(google('prof'), { code: '111111' }));
    await assertFails(edit(google('prof'), { mode: 'ventana' }));
  });
});

test('profesor con correo y contraseña', async (t) => {
  await reset({ allowed: ['prof', 'pw'] });
  await t.test('con el correo sin verificar no puede crear exámenes aunque esté autorizado', () =>
    assertFails(createExam(password('pw', emailOf('pw'), false), { owner: 'pw' })));
  await t.test('con el correo sin verificar no puede solicitar acceso', () =>
    assertFails(password('pw2', emailOf('pw2'), false).ref('accessRequests/pw2').set({ email: emailOf('pw2'), requestedAt: TS })));
  await t.test('una cuenta sin verificar con el correo de la administradora no la suplanta', () =>
    assertFails(password('intruso', emailOf('admin'), false).ref('accessRequests').get()));
  await t.test('con el correo verificado solicita acceso', () =>
    assertSucceeds(password('pw2').ref('accessRequests/pw2').set({ email: emailOf('pw2'), requestedAt: TS })));
  await t.test('con el correo verificado y autorizado crea el examen', () =>
    assertSucceeds(createExam(password('pw'), { owner: 'pw' })));
  await t.test('otro proveedor (no Google ni contraseña) no puede crear exámenes', () =>
    assertFails(createExam(otherProvider('prof'), { examId: 'exam2', code: '654321' })));
});

test('herramientas favoritas', async (t) => {
  await reset();
  const fav = { 0: { name: 'fProperties', url: 'https://fproperties.jfcoronel.org/' } };
  await t.test('el profesor guarda sus favoritas', () => assertSucceeds(google('prof').ref('teachers/prof/favorites').set(fav)));
  await t.test('y las lee', () => assertSucceeds(google('prof').ref('teachers/prof/favorites').get()));
  await t.test('puede dejar la lista vacía (false)', () => assertSucceeds(google('prof').ref('teachers/prof/favorites').set(false)));
  await t.test('otro profesor no puede leerlas ni escribirlas', async () => {
    await assertFails(google('otro').ref('teachers/prof/favorites').get());
    await assertFails(google('otro').ref('teachers/prof/favorites').set(fav));
  });
  await t.test('un alumno anónimo no puede', () => assertFails(anon('prof').ref('teachers/prof/favorites').set(fav)));
  await t.test('con el correo sin verificar no puede', () => assertFails(password('prof', emailOf('prof'), false).ref('teachers/prof/favorites').set(fav)));
  await t.test('rechaza URLs que no son http(s)', () =>
    assertFails(google('prof').ref('teachers/prof/favorites').set({ 0: { name: 'x', url: 'javascript:alert(1)' } })));
  await t.test('rechaza campos de más', () =>
    assertFails(google('prof').ref('teachers/prof/favorites').set({ 0: { ...fav[0], extra: 1 } })));
  await t.test('rechaza otros valores sueltos', () => assertFails(google('prof').ref('teachers/prof/favorites').set(true)));
});

test('unirse y leer', async (t) => {
  await reset();
  await createExam(google('prof'));
  await t.test('el alumno resuelve el código', () => assertSucceeds(anon('al1').ref(`codes/${CODE}`).get()));
  await t.test('no se pueden listar los códigos', () => assertFails(anon('al1').ref('codes').get()));
  await t.test('no puede leer el examen antes de unirse', () => assertFails(anon('al1').ref(`exams/${EXAM}/meta`).get()));
  await t.test('código incorrecto: no se une', () => assertFails(join('al1', { code: '999999' })));
  await t.test('no puede unirse en nombre de otro', () =>
    assertFails(anon('al1').ref(`exams/${EXAM}/students/al2`).set({ name: 'X', code: CODE, joinedAt: TS })));
  await t.test('se une con el código correcto', () => assertSucceeds(join('al1')));
  await t.test('no puede volver a escribir su ficha', () => assertFails(join('al1')));
  await t.test('ya lee la configuración del examen', () => assertSucceeds(anon('al1').ref(`exams/${EXAM}/meta`).get()));
  await t.test('no lee la lista de alumnos ni los eventos', async () => {
    await assertFails(anon('al1').ref(`exams/${EXAM}/students`).get());
    await assertFails(anon('al1').ref(`exams/${EXAM}/events`).get());
    await assertFails(anon('al1').ref(`exams/${EXAM}`).get());
  });
  await t.test('el profesor lo lee todo', () => assertSucceeds(google('prof').ref(`exams/${EXAM}`).get()));
  await t.test('otro profesor no lee nada', () => assertFails(google('otro').ref(`exams/${EXAM}`).get()));
  await t.test('presencia propia sí, ajena no', async () => {
    await assertSucceeds(anon('al1').ref(`exams/${EXAM}/presence/al1`).set({ online: true, changedAt: TS }));
    await assertFails(anon('al1').ref(`exams/${EXAM}/presence/al2`).set({ online: true, changedAt: TS }));
  });
});

test('eventos y ciclo de vida', async (t) => {
  await reset();
  await createExam(google('prof'));
  await join('al1');
  await t.test('no registra eventos antes de iniciar', () => assertFails(event('al1', 'c0', { type: 'exam_enter' })));
  await t.test('no puede terminar antes de iniciar', () => assertFails(anon('al1').ref(`exams/${EXAM}/submitted/al1`).set(TS)));
  await t.test('el alumno no puede iniciar el examen', () =>
    assertFails(setStatus(anon('al1'), 'active', { startedAt: TS })));
  await t.test('startedAt debe ser la hora del servidor', () =>
    assertFails(setStatus(google('prof'), 'active', { startedAt: 1 })));
  await t.test('el profesor inicia el examen', () => assertSucceeds(setStatus(google('prof'), 'active', { startedAt: TS })));
  await t.test('iniciado, ya no se cambian nombre, tolerancia ni aviso', async () => {
    const m = google('prof').ref(`exams/${EXAM}/meta`);
    await assertFails(m.update({ name: 'Otro nombre' }));
    await assertFails(m.update({ toleranceMs: 0 }));
    await assertFails(m.update({ alertText: 'Otro' }));
  });
  await t.test('evento válido', () => assertSucceeds(event('al1', 'c1', { type: 'away_start', reason: 'Página oculta' })));
  await t.test('away_end con duración', () => assertSucceeds(event('al1', 'c2', { type: 'away_end', durationMs: 8000 })));
  await t.test('un reenvío con el mismo clientId no duplica', () => assertFails(event('al1', 'c1', { type: 'away_start' })));
  await t.test('tipo de evento no válido', () => assertFails(event('al1', 'c3', { type: 'hack' })));
  await t.test('durationMs solo en away_end', () => assertFails(event('al1', 'c4', { type: 'away_start', durationMs: 5 })));
  await t.test('durationMs fuera de rango', () => assertFails(event('al1', 'c5', { type: 'away_end', durationMs: -1 })));
  await t.test('elemento ajeno con su descripción', () =>
    assertSucceeds(event('al1', 'c20', { type: 'foreign_element', what: '<sider-root#sider>' })));
  await t.test('what solo en foreign_element', () => assertFails(event('al1', 'c21', { type: 'away_start', what: '<x>' })));
  await t.test('what de 120 caracteres como mucho', () =>
    assertFails(event('al1', 'c22', { type: 'foreign_element', what: 'x'.repeat(121) })));
  await t.test('ts lo pone el servidor, no el cliente', () =>
    assertFails(anon('al1').ref(`exams/${EXAM}/events/al1/c6`).set({ type: 'exam_enter', ts: 1 })));
  await t.test('no escribe eventos de otro alumno', () =>
    assertFails(anon('al1').ref(`exams/${EXAM}/events/al2/c7`).set({ type: 'exam_enter', ts: TS })));
  await t.test('quien no se ha unido no escribe eventos', () => assertFails(event('intruso', 'c8', { type: 'exam_enter' })));

  const submit = (uid, cid) => anon(uid).ref().update({
    [`exams/${EXAM}/events/${uid}/${cid}`]: { type: 'exam_submit', ts: TS, clientTs: Date.now() },
    [`exams/${EXAM}/submitted/${uid}`]: TS,
  });
  await join('al2');
  await t.test('el alumno termina su examen', () => assertSucceeds(submit('al1', 's1')));
  await t.test('no puede terminarlo dos veces', () => assertFails(anon('al1').ref(`exams/${EXAM}/submitted/al1`).set(TS)));
  await t.test('tras terminar no registra más eventos', () => assertFails(event('al1', 'c10', { type: 'away_start' })));
  await t.test('no puede marcar como terminado a otro', () => assertFails(anon('al1').ref(`exams/${EXAM}/submitted/al2`).set(TS)));
  await t.test('la hora de entrega la pone el servidor', () => assertFails(anon('al2').ref(`exams/${EXAM}/submitted/al2`).set(1)));
  await t.test('lee sus propios eventos, no los de otros (para ver su tiempo fuera)', async () => {
    await assertSucceeds(anon('al1').ref(`exams/${EXAM}/events/al1`).get());
    await assertFails(anon('al1').ref(`exams/${EXAM}/events/al2`).get());
  });
  await t.test('lee su propia entrega, no la de otros', async () => {
    await assertSucceeds(anon('al1').ref(`exams/${EXAM}/submitted/al1`).get());
    await assertFails(anon('al1').ref(`exams/${EXAM}/submitted/al2`).get());
  });
  await t.test('los demás siguen registrando eventos', () => assertSucceeds(event('al2', 'c11', { type: 'exam_enter' })));

  await t.test('el profesor finaliza y libera el código', () => assertSucceeds(google('prof').ref().update({
    [`exams/${EXAM}/meta/status`]: 'finished', [`exams/${EXAM}/meta/endedAt`]: TS, [`codes/${CODE}`]: null,
  })));
  await t.test('no registra eventos con el examen finalizado', () => assertFails(event('al1', 'c9', { type: 'away_start' })));
  await t.test('no se puede unir a un examen finalizado', () => assertFails(join('al2')));
  await t.test('un examen finalizado no se reabre', () => assertFails(setStatus(google('prof'), 'active')));
  await t.test('el código se puede reutilizar', () =>
    assertSucceeds(createExam(google('otro'), { examId: 'exam2', owner: 'otro' })));
});

test('código de un examen finalizado sin liberar', async () => {
  await reset();
  await createExam(google('prof'));
  await setStatus(google('prof'), 'finished', { endedAt: TS });
  await assertSucceeds(createExam(google('otro'), { examId: 'exam2', owner: 'otro' }));
});

test('borrar examen', async (t) => {
  await reset();
  await createExam(google('prof'));
  await t.test('otro profesor no puede', () => assertFails(google('otro').ref(`exams/${EXAM}`).remove()));
  await t.test('el propietario sí', () => assertSucceeds(google('prof').ref(`exams/${EXAM}`).remove()));
});

test('profesores autorizados', async (t) => {
  await reset({ allowed: [] });
  const nuevo = () => google('nuevo', 'ana.maria.lopez@us.es');
  await t.test('sin autorizar no puede crear exámenes', () => assertFails(createExam(nuevo(), { owner: 'nuevo' })));
  await t.test('con el correo sin verificar tampoco', () =>
    assertFails(google('nuevo', 'ana.maria.lopez@us.es', false).ref('accessRequests/nuevo').set({ email: 'ana.maria.lopez@us.es', requestedAt: TS })));
  await t.test('un alumno anónimo no puede solicitar acceso', () =>
    assertFails(anon('al1').ref('accessRequests/al1').set({ email: 'x@y.z', requestedAt: TS })));
  await t.test('solicita acceso con su propio correo', () =>
    assertSucceeds(nuevo().ref('accessRequests/nuevo').set({ email: 'ana.maria.lopez@us.es', name: 'Ana', requestedAt: TS })));
  await t.test('no puede solicitarlo con otro correo', () =>
    assertFails(nuevo().ref('accessRequests/nuevo').set({ email: 'admin@us.es', requestedAt: TS })));
  await t.test('no puede autorizarse a sí mismo', () =>
    assertFails(nuevo().ref(`allowedTeachers/${key('ana.maria.lopez@us.es')}`).set({ email: 'ana.maria.lopez@us.es', addedAt: TS })));
  await t.test('no puede hacerse administrador', () =>
    assertFails(nuevo().ref(`admins/${key('ana.maria.lopez@us.es')}`).set(true)));
  await t.test('no ve las solicitudes de otros ni la lista de autorizados', async () => {
    await assertFails(nuevo().ref('accessRequests').get());
    await assertFails(nuevo().ref('allowedTeachers').get());
  });
  await t.test('ve su propia solicitud y si está autorizado', async () => {
    await assertSucceeds(nuevo().ref('accessRequests/nuevo').get());
    await assertSucceeds(nuevo().ref(`allowedTeachers/${key('ana.maria.lopez@us.es')}`).get());
  });
  await t.test('la administradora ve solicitudes y autorizados', async () => {
    await assertSucceeds(google('admin').ref('accessRequests').get());
    await assertSucceeds(google('admin').ref('allowedTeachers').get());
  });
  await t.test('un profesor autorizado no es administrador', () => assertFails(google('otro').ref('accessRequests').get()));
  await t.test('la clave debe corresponder al correo', () =>
    assertFails(google('admin').ref('allowedTeachers/otra-clave').set({ email: 'ana.maria.lopez@us.es', addedAt: TS })));
  await t.test('la administradora aprueba (todos los puntos del correo se sustituyen)', () => assertSucceeds(google('admin').ref().update({
    [`allowedTeachers/${key('ana.maria.lopez@us.es')}`]: { email: 'ana.maria.lopez@us.es', addedAt: TS, addedBy: 'admin@us.es' },
    'accessRequests/nuevo': null,
  })));
  await t.test('ya puede crear exámenes', () => assertSucceeds(createExam(nuevo(), { owner: 'nuevo' })));
  await t.test('la administradora retira el permiso', () =>
    assertSucceeds(google('admin').ref(`allowedTeachers/${key('ana.maria.lopez@us.es')}`).remove()));
  await t.test('sin permiso no crea exámenes nuevos', () =>
    assertFails(createExam(nuevo(), { examId: 'exam2', code: '654321', owner: 'nuevo' })));
  await t.test('pero sí puede finalizar y borrar los suyos', async () => {
    await assertSucceeds(setStatus(nuevo(), 'finished', { endedAt: TS }));
    await assertSucceeds(nuevo().ref().update({ [`exams/${EXAM}`]: null, [`teachers/nuevo/exams/${EXAM}`]: null }));
  });
  await t.test('la administradora crea exámenes sin estar en la lista', () =>
    assertSucceeds(createExam(google('admin'), { examId: 'exam3', code: '111111', owner: 'admin' })));
});

test('número de orden', async (t) => {
  await reset();
  await createExam(google('prof'));
  const num = async (uid) => (await google('prof').ref(`exams/${EXAM}/students/${uid}/num`).get()).val();
  await t.test('el primero recibe el 1', async () => { await assertSucceeds(join('al1')); assert.equal(await num('al1'), 1); });
  await t.test('no puede repetir un número ya asignado', () => assertFails(join('al2', { num: 1 })));
  await t.test('no puede saltarse números', () => assertFails(join('al2', { num: 3 })));
  await t.test('no se une sin actualizar el contador', () =>
    assertFails(anon('al2').ref(`exams/${EXAM}/students/al2`).set({ name: 'X', code: CODE, num: 2, joinedAt: TS })));
  await t.test('no puede tocar el contador sin unirse', () => assertFails(anon('al2').ref(`exams/${EXAM}/lastNum`).set(2)));
  await t.test('quien ya está unido no puede mover el contador', () => assertFails(anon('al1').ref(`exams/${EXAM}`).update({
    lastNum: 2, 'students/al1/num': 2,
  })));
  await t.test('el segundo recibe el 2', async () => { await assertSucceeds(join('al2')); assert.equal(await num('al2'), 2); });
  await t.test('si varios se unen a la vez con el mismo número, solo uno lo consigue', async () => {
    const r = await Promise.allSettled(['al3', 'al4', 'al5'].map((u) => join(u, { num: 3 })));
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  });
});

test('duración y fin por tiempo', async (t) => {
  await reset();
  await createExam(google('prof'));
  await join('al1');
  const duration = (db, min) => db.ref(`exams/${EXAM}/meta/durationMin`).set(min);
  /** Simula que el examen empezó hace `agoMin` minutos (startedAt solo lo puede poner el servidor). */
  const startedAgo = (agoMin) => env.withSecurityRulesDisabled((ctx) =>
    ctx.database().ref(`exams/${EXAM}/meta/startedAt`).set(Date.now() - agoMin * 60_000));
  await t.test('el profesor cambia la duración antes de empezar', () => assertSucceeds(duration(google('prof'), 60)));
  await t.test('otro profesor no puede', () => assertFails(duration(google('otro'), 120)));
  await t.test('el alumno no puede', () => assertFails(duration(anon('al1'), 120)));
  await t.test('fuera de rango, no', () => assertFails(duration(google('prof'), 601)));
  await setStatus(google('prof'), 'active', { startedAt: TS });
  await t.test('y durante el examen', () => assertSucceeds(duration(google('prof'), 90)));
  await startedAgo(91);
  await t.test('agotado el tiempo, durante la cortesía, sí registra eventos', () => assertSucceeds(event('al1', 'g1', { type: 'away_start' })));
  await startedAgo(93);
  await t.test('pasada la cortesía, no registra eventos', () => assertFails(event('al1', 'g2', { type: 'away_start' })));
  await t.test('ni puede terminar', () => assertFails(anon('al1').ref(`exams/${EXAM}/submitted/al1`).set(TS)));
  await t.test('si el profesor alarga el tiempo, vuelve a registrar', async () => {
    await assertSucceeds(duration(google('prof'), 100));
    await assertSucceeds(event('al1', 'g3', { type: 'away_end', durationMs: 1000 }));
  });
  await setStatus(google('prof'), 'finished', { endedAt: TS });
  await t.test('con el examen finalizado ya no se cambia', () => assertFails(duration(google('prof'), 120)));
});

test('herramientas: se cambian hasta que el examen termina', async (t) => {
  await reset();
  await createExam(google('prof'));
  await join('al1');
  const tools = (db, list) => db.ref(`exams/${EXAM}/meta/tools`).set(list);
  const PS = { name: 'pSolver', url: 'https://psolver.jfcoronel.org/' };
  await t.test('el profesor añade una antes de empezar', () =>
    assertSucceeds(tools(google('prof'), [{ name: 'fProperties', url: 'https://fproperties.jfcoronel.org/' }, PS])));
  await t.test('otro profesor no puede', () => assertFails(tools(google('otro'), [PS])));
  await t.test('el alumno no puede', () => assertFails(tools(anon('al1'), [PS])));
  await t.test('URL no http(s), no', () => assertFails(tools(google('prof'), [{ name: 'x', url: 'javascript:alert(1)' }])));
  await t.test('más de 10, no', () => assertFails(tools(google('prof'), Array.from({ length: 11 }, () => PS))));
  await setStatus(google('prof'), 'active', { startedAt: TS });
  await t.test('durante el examen quita una', () => assertSucceeds(tools(google('prof'), [PS])));
  await t.test('y las quita todas', () => assertSucceeds(tools(google('prof'), null)));
  await t.test('y vuelve a añadir', () => assertSucceeds(tools(google('prof'), [PS])));
  await setStatus(google('prof'), 'finished', { endedAt: TS });
  await t.test('con el examen finalizado ya no se cambian', () => assertFails(tools(google('prof'), [PS, PS])));
});

test('preguntas, clave y respuestas', async (t) => {
  await reset();
  await createExam(google('prof'));
  await join('al1');
  await join('al2');
  const Q = [
    { type: 'num', text: 'Masa con {P} kPa', points: 2, unit: 'kg', vars: [{ name: 'P', min: 100, max: 300, step: 10 }, { name: 'V', list: [0.5, 1] }] },
    { type: 'mc', text: '¿Unidad?', points: 1, options: ['kJ/kg', 'kJ'] },
  ];
  const K = [{ formula: 'P*V/287', tol: 1 }, { correct: 0 }];
  const qRef = (db) => db.ref(`exams/${EXAM}/questions`);
  const kRef = (db) => db.ref(`exams/${EXAM}/key`);
  const answer = (uid, q, v, owner = uid) => anon(uid).ref(`exams/${EXAM}/answers/${owner}/${q}`).set(v);

  await t.test('en espera, el profesor guarda preguntas y clave', async () => {
    await assertSucceeds(qRef(google('prof')).set(Q));
    await assertSucceeds(kRef(google('prof')).set(K));
  });
  await t.test('otro profesor o un alumno no pueden escribirlas', async () => {
    await assertFails(qRef(google('otro')).set(Q));
    await assertFails(kRef(anon('al1')).set(K));
  });
  await t.test('se validan tipo, puntos, variables y campos de más', async () => {
    await assertFails(qRef(google('prof')).set([{ ...Q[0], type: 'essay' }]));
    await assertFails(qRef(google('prof')).set([{ ...Q[0], points: 101 }]));
    await assertFails(qRef(google('prof')).set([{ ...Q[0], vars: [{ name: '1P', list: [1] }] }]));
    await assertFails(qRef(google('prof')).set([{ ...Q[0], extra: 1 }]));
    await assertFails(kRef(google('prof')).set([{ formula: 'P', tol: 200 }]));
  });
  await t.test('preguntas de huecos con su clave', async () => {
    await assertSucceeds(qRef(google('prof')).child('2').set({ type: 'gap', text: 'Se mide en [[0]] y vale [[1]]', points: 2 }));
    await assertSucceeds(kRef(google('prof')).child('2').set({ tol: 1, gaps: [{ answers: ['kJ/kg', 'kJ·kg^-1'] }, { formula: 'P*2' }] }));
    await assertFails(kRef(google('prof')).child('2/gaps/0/extra').set('x'));
  });
  await t.test('en espera, el profesor elige mezclar el orden de las preguntas', async () => {
    await assertSucceeds(google('prof').ref(`exams/${EXAM}/meta/shuffle`).set(true));
    await assertFails(google('prof').ref(`exams/${EXAM}/meta/shuffle`).set('sí'));
    await assertFails(anon('al1').ref(`exams/${EXAM}/meta/shuffle`).set(false));
  });
  await t.test('en espera, el profesor elige mostrar la nota al alumno', async () => {
    await assertSucceeds(google('prof').ref(`exams/${EXAM}/meta/showGrade`).set(true));
    await assertFails(google('prof').ref(`exams/${EXAM}/meta/showGrade`).set(1));
    await assertFails(anon('al1').ref(`exams/${EXAM}/meta/showGrade`).set(false));
  });
  await t.test('en espera, el profesor elige mostrar la corrección al finalizar', async () => {
    await assertSucceeds(google('prof').ref(`exams/${EXAM}/meta/showSolutions`).set(true));
    await assertFails(google('prof').ref(`exams/${EXAM}/meta/showSolutions`).set('sí'));
    await assertFails(anon('al1').ref(`exams/${EXAM}/meta/showSolutions`).set(false));
  });
  await t.test('en la sala de espera el alumno no ve las preguntas', () => assertFails(qRef(anon('al1')).get()));
  await t.test('el alumno no lee nunca la clave', () => assertFails(kRef(anon('al1')).get()));
  await t.test('en espera no se puede responder', () => assertFails(answer('al1', 0, 12.5)));

  await setStatus(google('prof'), 'active', { startedAt: TS });
  await t.test('empezado, el alumno ve las preguntas pero no la clave', async () => {
    await assertSucceeds(qRef(anon('al1')).get());
    await assertFails(kRef(anon('al1')).get());
  });
  await t.test('quien no se ha unido no ve las preguntas', () => assertFails(qRef(anon('intruso')).get()));
  await t.test('empezado, el profesor ya no cambia preguntas ni clave', async () => {
    await assertFails(qRef(google('prof')).set(Q.slice(0, 1)));
    await assertFails(kRef(google('prof')).child('0/tol').set(50));
  });
  await t.test('el alumno guarda y cambia sus respuestas', async () => {
    await assertSucceeds(answer('al1', 0, 12.5));
    await assertSucceeds(answer('al1', 0, 13));
    await assertSucceeds(answer('al1', 1, 0));
  });
  await t.test('puede borrar una respuesta', () => assertSucceeds(answer('al1', 1, null)));
  await t.test('en huecos responde con texto, hueco a hueco', async () => {
    await assertSucceeds(anon('al1').ref(`exams/${EXAM}/answers/al1/2/0`).set('kJ/kg'));
    await assertSucceeds(anon('al1').ref(`exams/${EXAM}/answers/al1/2/1`).set('300'));
    await assertFails(anon('al1').ref(`exams/${EXAM}/answers/al1/2/1`).set('x'.repeat(201)));
    await assertFails(anon('al1').ref(`exams/${EXAM}/answers/al1/2/x`).set('a'));
  });
  await t.test('empezado, ya no cambia si se mezclan las preguntas', () =>
    assertFails(google('prof').ref(`exams/${EXAM}/meta/shuffle`).set(false)));
  await t.test('solo números, en preguntas que existan', async () => {
    await assertFails(answer('al1', 0, 'doce'));
    await assertFails(answer('al1', 'x', 1));
  });
  await t.test('no responde por otro alumno ni lee sus respuestas', async () => {
    await assertFails(answer('al1', 0, 1, 'al2'));
    await assertFails(anon('al1').ref(`exams/${EXAM}/answers/al2`).get());
    await assertSucceeds(anon('al1').ref(`exams/${EXAM}/answers/al1`).get());
  });
  await t.test('quien no se ha unido no responde', () => assertFails(answer('intruso', 0, 1)));
  await t.test('el profesor lee todas las respuestas', () => assertSucceeds(google('prof').ref(`exams/${EXAM}/answers`).get()));
  await t.test('entrega las preguntas sin terminar: ya no las cambia, pero sigue en el examen', async () => {
    await assertSucceeds(answer('al2', 1, 0));
    await assertFails(anon('al1').ref(`exams/${EXAM}/quizSubmitted/al2`).set(TS)); // por otro, no
    await assertSucceeds(anon('al2').ref().update({
      [`exams/${EXAM}/events/al2/cq1`]: { type: 'quiz_submit', ts: TS, clientTs: Date.now() },
      [`exams/${EXAM}/quizSubmitted/al2`]: TS,
    }));
    await assertFails(answer('al2', 1, 1));
    await assertFails(anon('al2').ref(`exams/${EXAM}/answers/al2/2/0`).set('otra'));
    await assertFails(anon('al2').ref(`exams/${EXAM}/quizSubmitted/al2`).set(TS)); // una sola vez
    await assertFails(anon('al2').ref(`exams/${EXAM}/quizSubmitted/al2`).set(12345)); // hora del servidor
    await assertSucceeds(anon('al2').ref(`exams/${EXAM}/events/al2/cq2`).set({ type: 'away_start', ts: TS, reason: 'blur' }));
    await assertSucceeds(google('prof').ref(`exams/${EXAM}/quizSubmitted`).get());
    await assertSucceeds(anon('al2').ref(`exams/${EXAM}/quizSubmitted/al2`).get());
    await assertFails(anon('al1').ref(`exams/${EXAM}/quizSubmitted/al2`).get());
  });
  const grade = (db, uid, g) => db.ref(`exams/${EXAM}/grades/${uid}`).set(g);
  await t.test('la nota: la escribe el profesor cuando el alumno ha entregado', async () => {
    await assertFails(grade(google('prof'), 'al1', { score: 1, total: 3 })); // al1 aún no ha entregado
    await assertFails(grade(anon('al2'), 'al2', { score: 3, total: 3 })); // el alumno no se pone nota
    await assertFails(grade(google('otro'), 'al2', { score: 1, total: 3 }));
    await assertFails(grade(google('prof'), 'al2', { score: 4, total: 3 }));
    await assertFails(grade(google('prof'), 'al2', { score: 1, total: 3, extra: 1 }));
    await assertSucceeds(grade(google('prof'), 'al2', { score: 2.5, total: 3 }));
  });
  await t.test('el alumno lee solo su nota', async () => {
    await assertSucceeds(anon('al2').ref(`exams/${EXAM}/grades/al2`).get());
    await assertFails(anon('al1').ref(`exams/${EXAM}/grades/al2`).get());
    await assertSucceeds(google('prof').ref(`exams/${EXAM}/grades`).get());
  });
  await t.test('empezado, ya no cambia si se muestra la nota', () =>
    assertFails(google('prof').ref(`exams/${EXAM}/meta/showGrade`).set(false)));
  await t.test('tras entregar ya no cambia sus respuestas', async () => {
    await assertSucceeds(anon('al1').ref(`exams/${EXAM}/submitted/al1`).set(TS));
    await assertFails(answer('al1', 0, 99));
  });
  await t.test('empezado, aunque haya entregado, el alumno no lee la clave', async () => {
    await assertFails(kRef(anon('al2')).get()); // al2 ya entregó el cuestionario
    await assertFails(google('prof').ref(`exams/${EXAM}/meta/showSolutions`).set(false)); // ya no se cambia
  });
  await t.test('con el examen finalizado nadie responde', async () => {
    await assertSucceeds(setStatus(google('prof'), 'finished', { endedAt: TS }));
    await assertFails(answer('al2', 0, 5));
  });
  await t.test('finalizado y con la opción, el alumno lee la clave para ver su corrección', async () => {
    await assertSucceeds(kRef(anon('al1')).get());
    await assertFails(kRef(anon('intruso')).get()); // quien no se unió, no
    await assertFails(kRef(anon('al1')).set(K)); // y nadie la cambia
  });
});

test('sin «mostrar la nota», no hay nota para el alumno', async (t) => {
  await reset();
  await createExam(google('prof'));
  await join('al1');
  await setStatus(google('prof'), 'active', { startedAt: TS });
  await assertSucceeds(anon('al1').ref(`exams/${EXAM}/submitted/al1`).set(TS));
  await t.test('el profesor no la escribe', () =>
    assertFails(google('prof').ref(`exams/${EXAM}/grades/al1`).set({ score: 1, total: 1 })));
  await t.test('el alumno no la lee', () => assertFails(anon('al1').ref(`exams/${EXAM}/grades/al1`).get()));
  await t.test('sin «mostrar la corrección», ni con el examen finalizado lee la clave', async () => {
    await assertSucceeds(setStatus(google('prof'), 'finished', { endedAt: TS }));
    await assertFails(anon('al1').ref(`exams/${EXAM}/key`).get());
  });
});

test('extensiones antes de entrar (meta.blockExtensions)', async (t) => {
  await reset();
  await createExam(google('prof'), { m: { blockExtensions: true } });
  await join('al1'); await join('al2');
  const ext = (db, uid) => db.ref(`exams/${EXAM}/extensions/${uid}`);
  const allow = (db, uid) => db.ref(`exams/${EXAM}/extAllowed/${uid}`);
  await t.test('en espera, el profesor activa o desactiva el bloqueo', async () => {
    await assertSucceeds(google('prof').ref(`exams/${EXAM}/meta/blockExtensions`).set(false));
    await assertSucceeds(google('prof').ref(`exams/${EXAM}/meta/blockExtensions`).set(true));
    await assertFails(google('prof').ref(`exams/${EXAM}/meta/blockExtensions`).set('sí'));
    await assertFails(anon('al1').ref(`exams/${EXAM}/meta/blockExtensions`).set(false));
  });
  await t.test('el alumno cuenta sus extensiones y las borra', async () => {
    await assertSucceeds(ext(anon('al1'), 'al1').set('<chatgpt-sidebar>'));
    await assertSucceeds(ext(anon('al1'), 'al1').remove());
    await assertSucceeds(ext(anon('al1'), 'al1').set('<chatgpt-sidebar>'));
  });
  await t.test('no las de otro, ni vacías ni larguísimas', async () => {
    await assertFails(ext(anon('al1'), 'al2').set('<x>'));
    await assertFails(ext(anon('al2'), 'al2').set(''));
    await assertFails(ext(anon('al2'), 'al2').set('x'.repeat(301)));
    await assertFails(ext(anon('intruso'), 'intruso').set('<x>'));
  });
  await t.test('el profesor las lee; el alumno no se deja entrar a sí mismo', async () => {
    await assertSucceeds(google('prof').ref(`exams/${EXAM}/extensions`).get());
    await assertFails(allow(anon('al1'), 'al1').set(true));
  });
  await t.test('el profesor deja entrar a un alumno unido; otro profesor no', async () => {
    await assertFails(allow(google('otro'), 'al1').set(true));
    await assertFails(allow(google('prof'), 'nadie').set(true));
    await assertFails(allow(google('prof'), 'al1').set('sí'));
    await assertSucceeds(allow(google('prof'), 'al1').set(true));
  });
  await t.test('cada alumno lee solo si le dejan entrar a él', async () => {
    await assertSucceeds(allow(anon('al1'), 'al1').get());
    await assertFails(allow(anon('al1'), 'al2').get());
  });
  await t.test('empezado, el bloqueo ya no cambia', async () => {
    await assertSucceeds(setStatus(google('prof'), 'active', { startedAt: TS }));
    await assertFails(google('prof').ref(`exams/${EXAM}/meta/blockExtensions`).set(false));
    await assertSucceeds(allow(google('prof'), 'al2').set(true)); // con el examen en marcha, sí deja entrar
  });
  await t.test('finalizado, ni el alumno ni el profesor las cambian', async () => {
    await assertSucceeds(setStatus(google('prof'), 'finished', { endedAt: TS }));
    await assertFails(ext(anon('al2'), 'al2').set('<x>'));
    await assertFails(allow(google('prof'), 'al2').remove());
  });
});
