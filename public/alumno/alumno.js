import { $, esc, uid, fmtClock, fmtDur, fmtTime, fmtGrade, mountFooter, GRACE_MS, examEndsAt, examClosesAt, studentLabel, toolUrlFor, isGoogleForm, prepareFormFrame, extLabel, WEBDRIVER } from '../common.js';
import { t, mountLangSwitch } from '../i18n/index.js';
import { createBackend } from '../backend.js';
import { mountQuizView } from './quiz-view.js';
import { reviewHtml } from '../review.js';
import { gradeStudent } from '../quiz.js';

const SESSION_KEY = 'examMonitor.alumno';
const NAME_KEY = 'examMonitor.ultimoNombre';
const POLL_MS = 500;
const TOOL_LOAD_MS = 20_000; // si una herramienta no ha cargado en este tiempo, se avisa al alumno

const be = createBackend();

// ---------- Estado ----------
let session = readJSON(SESSION_KEY); // { examId, name, num }
let exam = null;
let stopMeta = null;
let presence = null;
let clockOffset = 0;      // hora del servidor - Date.now()
let entered = false;      // el alumno está dentro del examen (pulsó «Entrar»; sobrevive a recargas, ver enteredKey)
let resuming = false;     // ha recargado estando dentro: al volver a la vista del examen se le avisa
let submittedAt = null;   // hora a la que el alumno terminó su examen (no se puede deshacer)
let away = null;          // { since, reason } mientras está fuera
let queue = [];           // eventos pendientes de confirmar por el servidor (sobreviven a recargas)
let myEvents = {};        // eventos propios ya guardados en el servidor: clientId -> evento
let stopMyEvents = null;
let quizView = null;      // pestaña «Preguntas» (si el examen tiene preguntas)
let quizQuestions = [];
let stopQuiz = null;      // suscripciones a preguntas y respuestas propias
let myGrade = null;       // nota del cuestionario, si el examen la muestra (la calcula el panel)
let stopGrade = null;
let extAllowed = false;   // el profesor le deja entrar con extensiones (meta.blockExtensions)
let stopExtAllowed = null;
let reportedExt;          // lo último que se ha contado al panel ('' = nada; undefined = aún no)
const QUIZ_KEY = '__preguntas'; // clave de la pestaña de preguntas (las de herramientas son URLs)

function readJSON(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
const queueKey = () => `examMonitor.cola.${session?.examId}`;
const submitKey = () => `examMonitor.entregado.${session?.examId}`;
// Pulsó «Entrar al examen»: si recarga, vuelve directamente al examen y la supervisión sigue desde que carga la página.
const enteredKey = () => `examMonitor.dentro.${session?.examId}`;
const saveQueue = () => { if (session) localStorage.setItem(queueKey(), JSON.stringify(queue)); };
const serverNow = () => Date.now() + clockOffset;
/** Se agotaron el tiempo y la cortesía: el examen está cerrado para este alumno aunque nadie lo haya finalizado. */
const timeOver = () => exam?.status === 'active' && serverNow() >= examClosesAt(exam);
const examOpen = () => exam?.status === 'active' && !submittedAt && !timeOver();

/** Tiempo fuera acumulado, calculado como en el panel del profesor: suma de los away_end (guardados o
 *  pendientes de enviar) más la salida en curso. Sale de los eventos del servidor, así que sobrevive a recargas. */
function awayTotalMs() {
  const all = { ...myEvents };
  for (const ev of queue) all[ev.clientId] = ev;
  const done = Object.values(all).filter((e) => e.type === 'away_end').reduce((a, e) => a + (e.durationMs || 0), 0);
  return done + (away ? Date.now() - away.since : 0);
}
function renderAwayTotal() {
  const text = t('exam.awayTotal', { dur: fmtDur(awayTotalMs()) });
  if ($('#bar-away').textContent !== text) $('#bar-away').textContent = text;
}

// ---------- Vistas ----------
const views = ['loading', 'join', 'wait', 'exam', 'done'];
function show(name) {
  for (const v of views) $(`#view-${v}`).hidden = v !== name;
}

function render() {
  quizView?.setShuffle(!!exam?.shuffle);
  quizView?.setGrade(!!exam?.showGrade, myGrade);
  quizView?.setLocked(!examOpen());
  if (!session || !exam) return show(session ? 'loading' : 'join');
  if (submittedAt || exam.status === 'finished' || timeOver()) { stopMonitoring(); renderDone(); return show('done'); }
  if (exam.status === 'active' && entered) {
    renderExamBar(); startMonitoring(); show('exam');
    if (resuming) resumeExam();
    return;
  }

  show('wait');
  $('#wait-hello').textContent = t('wait.hello', { name: session.name });
  $('#wait-num-box').hidden = !session.num;
  $('#wait-num').innerHTML = [...String(session.num ?? '')].map((d) => `<span>${d}</span>`).join('');
  $('#wait-exam-name').textContent = exam.name;
  $('#wait-waiting').hidden = exam.status !== 'waiting';
  $('#wait-ready').hidden = exam.status !== 'active';
  $('#wait-tools').innerHTML = exam.tools.length
    ? exam.tools.map((tool) => `<li><strong>${esc(tool.name)}</strong> <span class="muted">${esc(new URL(tool.url).hostname)}</span></li>`).join('')
    : `<li class="muted">${esc(t('wait.noTools'))}</li>`;
  const rules = [
    t('rules.keepOpen'),
    t('rules.tabMode'),
    exam.toleranceMs ? t('rules.awayTolerance', { dur: fmtDur(exam.toleranceMs) }) : t('rules.away'),
    t('rules.awayTotal'),
    t('rules.extensions'),
  ];
  $('#wait-rules-list').innerHTML = rules.map((r) => `<li>${esc(r)}</li>`).join('');
  renderWaitExtensions();
}

/**
 * En la sala de espera (y antes de pulsar «Entrar»), si ya hay una extensión metida en la página, se le pide que la
 * desactive y recargue. No se registra nada: las reglas solo aceptan eventos con el examen en marcha y entrado.
 * Las de panel lateral no se ven hasta que se usan; por eso la norma lo dice también.
 */
function renderWaitExtensions() {
  const inWait = !$('#view-wait').hidden && !!session && !!exam;
  const list = inWait ? foreignList() : [];
  const what = list.join(' ');
  // En la espera aún no hay eventos: se le cuenta al panel aparte lo que hay ahora (o que ya no hay nada).
  if (inWait && what !== reportedExt) {
    reportedExt = what;
    be.reportExtensions(session.examId, what || null).catch(() => { reportedExt = undefined; });
  }
  // Con meta.blockExtensions no puede entrar hasta que la desactive o el profesor le deje.
  const blocked = list.length > 0 && exam?.blockExtensions === true && !extAllowed;
  $('#wait-ext').hidden = !list.length;
  const key = blocked ? 'wait.extensionsBlocked' : extAllowed && exam?.blockExtensions === true ? 'wait.extensionsAllowed' : 'wait.extensions';
  const text = list.length ? t(key, { count: list.length, list: extLabel(what) }) : '';
  if ($('#wait-ext-text').textContent !== text) $('#wait-ext-text').textContent = text;
  $('#wait-ext-ask').hidden = !blocked;
  $('#btn-enter').disabled = blocked;
}
setInterval(renderWaitExtensions, 1000);
$('#btn-ext-reload').addEventListener('click', () => location.reload());

function renderDone() {
  $('#done-title').textContent = t(submittedAt ? 'done.submittedTitle' : 'done.title');
  $('#done-num').hidden = !session.num;
  $('#done-num').textContent = t('done.num', { num: session.num });
  $('#done-text').textContent = submittedAt ? t('done.submittedText', { time: fmtTime(submittedAt) }) : t('done.text');
  const enteredExam = Object.values(myEvents).some((e) => e.type === 'exam_enter');
  $('#done-away').hidden = !enteredExam;
  $('#done-away').textContent = t('done.awayTotal', { dur: fmtDur(awayTotalMs()) });
  // Nota del cuestionario: solo si el examen la muestra y el alumno llegó a ver las preguntas.
  $('#done-grade').hidden = !(exam.showGrade && enteredExam && quizQuestions.length);
  $('#done-grade').textContent = myGrade ? t('done.grade', { grade: fmtGrade(myGrade) }) : t('done.gradePending');
  $('#done-grade').classList.toggle('pending', !myGrade);
  // Corrección (meta.showSolutions): las reglas solo dejan leer la clave con el examen finalizado.
  const finished = exam.status === 'finished';
  $('#done-review-box').hidden = !(exam.showSolutions && enteredExam && quizQuestions.length);
  $('#done-review-wait').hidden = finished;
  $('#btn-review').hidden = !finished || !!$('#done-review').innerHTML;
}

$('#btn-review').addEventListener('click', async () => {
  const btn = $('#btn-review');
  btn.disabled = true;
  $('#done-review-error').hidden = true;
  try {
    const examId = session.examId, me = be.currentUser().uid;
    const [quiz, answers] = await Promise.all([be.getQuiz(examId), be.getMyAnswers(examId)]);
    const grade = gradeStudent(quiz.questions, quiz.key, answers, examId, me);
    $('#done-review').innerHTML = reviewHtml({ exam, quiz, answers, grade,
      student: { id: me, name: session.name, num: session.num }, times: { submittedAt }, forStudent: true });
    btn.hidden = true;
  } catch (err) {
    $('#done-review-error').textContent = t(`err.${err.code || 'network'}`);
    $('#done-review-error').hidden = false;
  } finally { btn.disabled = false; }
});

function renderExamBar() {
  $('#bar-student').textContent = studentLabel(session);
  renderAwayTotal();
}

// ---------- Unirse ----------
const params = new URLSearchParams(location.search);
if (params.get('code')) $('#join-code').value = params.get('code').replace(/\D/g, '').slice(0, 6);
$('#join-name').value = localStorage.getItem(NAME_KEY) || '';

$('#join-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#join-error');
  errEl.hidden = true;
  const showError = (msg) => { errEl.textContent = msg; errEl.hidden = false; };
  const name = $('#join-name').value.trim().replace(/\s+/g, ' ').slice(0, 80);
  const code = $('#join-code').value.replace(/\D/g, '');
  if (!name) return showError(t('err.name_required'));
  if (code.length !== 6) return showError(t('err.code_format'));
  const btn = e.submitter; btn.disabled = true;
  try {
    const r = await be.joinExam(code, name);
    localStorage.setItem(NAME_KEY, name);
    session = { examId: r.examId, name: r.name, num: r.num };
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    history.replaceState(null, '', location.pathname);
    startSession();
    render();
  } catch (err) {
    showError(t(`err.${err.code || 'network'}`));
  } finally { btn.disabled = false; }
});

// ---------- Conexión ----------
function startSession() {
  stopSession();
  queue = readJSON(queueKey()) || [];
  presence = be.presence(session.examId, { clientTs: serverNow, newId: uid });
  stopMeta = be.watchMeta(session.examId, (m) => {
    if (!m) return resetSession(); // el profesor ha borrado el examen
    exam = m;
    presence.setActive(examOpen());
    if (m.showGrade && !stopGrade) {
      stopGrade = be.watchMyGrade(session.examId, (g) => { myGrade = g; if (exam) render(); });
    }
    if (exam.status !== 'waiting' && !stopQuiz) watchQuiz(); // las reglas no dejan leerlas en espera
    if (exam.status === 'active' && entered) syncTools();
    render();
  }, (err) => { if (err.code === 'permission') resetSession(); });
  stopExtAllowed = be.watchExtAllowed(session.examId, (v) => { extAllowed = v; renderWaitExtensions(); });
  stopMyEvents = be.watchMyEvents(session.examId, (evs) => {
    myEvents = evs;
    if (exam) render();
  });
  queue.forEach(deliver); // reenvío de lo que quedó pendiente antes de recargar
}

/** Preguntas y respuestas propias, en vivo. Sin preguntas, no hay pestaña. */
function watchQuiz() {
  const examId = session.examId;
  if (!quizView) {
    const pane = document.createElement('div');
    pane.className = 'quiz-pane';
    pane.id = 'quiz-pane';
    pane.hidden = true;
    $('#tool-area').prepend(pane);
    quizView = mountQuizView(pane, { examId, uid: be.currentUser().uid, save: (path, v) => be.saveAnswer(examId, path, v),
      submit: () => be.submitQuiz(examId, { clientId: uid(), clientTs: serverNow() }) });
  }
  const offQ = be.watchQuestions(examId, (list) => {
    const had = quizQuestions.length;
    quizQuestions = list;
    quizView.setQuestions(list);
    if (entered && exam?.status === 'active' && had !== list.length) syncTools();
  }, () => {});
  const offA = be.watchMyAnswers(examId, (a) => quizView.setAnswers(a));
  const offS = be.watchMyQuizSubmitted(examId, (ts) => quizView.setSubmitted(ts));
  stopQuiz = () => { offQ(); offA(); offS(); };
}

function stopSession() {
  stopQuiz?.(); stopQuiz = null; quizQuestions = [];
  stopGrade?.(); stopGrade = null; myGrade = null;
  $('#done-review').innerHTML = '';
  if (quizView) { $('#quiz-pane')?.remove(); quizView = null; }
  stopMeta?.(); stopMeta = null;
  stopMyEvents?.(); stopMyEvents = null; myEvents = {};
  stopExtAllowed?.(); stopExtAllowed = null; extAllowed = false; reportedExt = undefined;
  presence?.stop(); presence = null;
}

be.onServerOffset((ms) => { clockOffset = ms; });
be.onConnected((online) => {
  const pill = $('#bar-conn');
  pill.textContent = t(online ? 'conn.online' : 'conn.offline');
  pill.className = `pill ${online ? 'ok' : 'warn'}`;
  pill.title = online ? '' : t('conn.offlineHint');
  pill.dataset.online = String(online);
  pill.hidden = online; // en la barra solo se avisa cuando no hay conexión
});

function sendEvent(type, extra = {}) {
  const ev = { clientId: uid(), type, clientTs: serverNow(), ...extra };
  queue.push(ev);
  saveQueue();
  deliver(ev);
}

/** El evento sale de la cola cuando el servidor lo confirma, o cuando lo rechaza (duplicado, examen cerrado). */
function deliver(ev) {
  const examId = session.examId;
  be.sendEvent(examId, ev).then(ack, (err) => { if (err.code === 'permission') ack(); });
  function ack() {
    if (session?.examId !== examId) return;
    queue = queue.filter((q) => q.clientId !== ev.clientId);
    saveQueue();
  }
}

function resetSession() {
  stopSession();
  stopMonitoring();
  if (session) { localStorage.removeItem(queueKey()); localStorage.removeItem(submitKey()); localStorage.removeItem(enteredKey()); }
  localStorage.removeItem(SESSION_KEY);
  session = null; exam = null; entered = false; resuming = false; submittedAt = null;
  render();
}

// ---------- Entrar al examen ----------
$('#btn-enter').addEventListener('click', async () => {
  if ($('#btn-enter').disabled) return; // extensión en la página (ver renderWaitExtensions)
  await goFullscreen();
  entered = true;
  localStorage.setItem(enteredKey(), '1');
  sendEvent('exam_enter');
  syncTools();
  render();
  startMonitoring();
});

/**
 * Ha recargado (o cerrado y vuelto a abrir) la página estando dentro: ya está supervisado desde que cargó.
 * 'exam_enter' le dice al panel que ha vuelto (el 'page_leave' de la recarga ya quedó registrado). La pantalla
 * completa necesita un clic del alumno: se le pide en el diálogo.
 */
function resumeExam() {
  resuming = false;
  sendEvent('exam_enter');
  notice = { ...notice, resumed: true };
  renderNotice();
}

async function goFullscreen() {
  try { if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); }
  catch { /* navegador sin soporte o bloqueado: seguimos igualmente */ }
}

// ---------- Terminar el examen ----------
// Confirmación dentro de la página: un confirm() del navegador podría sacarle de pantalla completa.
$('#btn-submit').addEventListener('click', () => {
  const unsaved = quizView?.unsaved > 0 && !quizView.submitted;
  $('#submit-unsaved').hidden = !unsaved;
  $('#submit-dialog').hidden = false;
  $('#btn-submit-no').focus();
});
$('#btn-submit-no').addEventListener('click', () => { $('#submit-dialog').hidden = true; });
$('#btn-submit-yes').addEventListener('click', () => {
  $('#submit-dialog').hidden = true;
  submittedAt = serverNow();
  localStorage.setItem(submitKey(), String(submittedAt));
  stopMonitoring();              // antes de salir de pantalla completa, para no registrarlo como salida
  presence?.setActive(false);    // ya no se registra 'disconnected' al cerrar
  be.submitExam(session.examId, { clientId: uid(), clientTs: submittedAt }).catch(() => {});
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  render();
});

// ---------- Herramientas ----------
// Cada herramienta en un iframe dentro de esta página. Se crean al abrir la pestaña por primera vez
// y luego solo se ocultan, para no perder lo que el alumno haya hecho.
// Si no termina de cargar (sin red, servidor caído), se le dice al alumno con un botón para reintentar.
// Una web que prohíbe que la incrusten no se detecta (dispara `load` con la página de error del
// navegador): eso se comprueba antes, con la vista previa de crear examen.
// El profesor puede cambiar las herramientas durante el examen: las que siguen (misma URL) conservan
// su iframe; las quitadas desaparecen y las nuevas se añaden como pestañas.
let panes = new Map();   // clave → { tool, frame?, box?, loaded, timer }
let currentKey = null;
let toolsShown = null;   // herramientas que se mostraron la última vez (para avisar de los cambios)
let toolChangeAt = 0;    // al quitar el iframe con el foco puede haber un instante sin foco: no es salida

/** Clave estable de cada herramienta: su URL (con un número si se repite). */
function keysOf(tools) {
  const seen = new Map();
  return tools.map((tool) => {
    const n = (seen.get(tool.url) || 0) + 1;
    seen.set(tool.url, n);
    return n === 1 ? tool.url : `${tool.url}#${n}`;
  });
}

function showPanes() {
  const qp = $('#quiz-pane');
  if (qp) qp.hidden = currentKey !== QUIZ_KEY;
  panes.forEach((p, k) => {
    if (!p.frame) return;
    p.frame.hidden = k !== currentKey;
    p.box.hidden = k !== currentKey || p.loaded || !!p.timer;
  });
  [...$('#tool-tabs').children].forEach((b) => b.setAttribute('aria-selected', String(b.dataset.key === currentKey)));
}

function loadPane(p) {
  p.loaded = false;
  clearTimeout(p.timer);
  p.timer = setTimeout(() => { p.timer = null; showPanes(); }, TOOL_LOAD_MS);
  p.frame.src = toolUrlFor(p.tool.url, session);
  showPanes();
}

function selectTool(key) {
  currentKey = key;
  if (key === QUIZ_KEY) { showPanes(); return; }
  const p = panes.get(key);
  if (p && !p.frame) {
    const f = document.createElement('iframe');
    f.title = p.tool.name;
    f.allow = 'clipboard-read; clipboard-write; fullscreen';
    if (isGoogleForm(p.tool.url)) prepareFormFrame(f);
    const box = document.createElement('div');
    box.className = 'tool-failed';
    box.setAttribute('role', 'alert');
    box.innerHTML = `<div><h2></h2><p></p><button class="btn-primary"></button></div>`;
    f.addEventListener('load', () => { p.loaded = true; clearTimeout(p.timer); p.timer = null; showPanes(); });
    box.querySelector('button').addEventListener('click', () => loadPane(p));
    $('#tool-area').append(f, box);
    Object.assign(p, { frame: f, box });
    renderPaneTexts(p);
    ownFrames.add(f);
    loadPane(p);
  }
  showPanes();
}

function renderPaneTexts(p) {
  if (!p.box) return;
  p.box.querySelector('h2').textContent = t('exam.toolFailedTitle', { name: p.tool.name });
  p.box.querySelector('p').textContent = t('exam.toolFailedText');
  p.box.querySelector('button').textContent = t('exam.toolRetry');
}

function removePane(p) {
  clearTimeout(p.timer);
  if (p.frame && document.activeElement === p.frame) toolChangeAt = Date.now();
  p.frame?.remove();
  p.box?.remove();
}

/** Pone las pestañas y los iframes de acuerdo con exam.tools, conservando los que no cambian. */
function syncTools() {
  if (!exam) return;
  renderExamBar();
  const tools = exam.tools;
  const keys = keysOf(tools);
  const next = new Map();
  keys.forEach((k, i) => {
    const p = panes.get(k) || { loaded: false, timer: null };
    p.tool = tools[i];
    if (p.frame) p.frame.title = p.tool.name;
    renderPaneTexts(p);
    next.set(k, p);
  });
  panes.forEach((p, k) => { if (!next.has(k)) removePane(p); });
  panes = next;

  const tabs = $('#tool-tabs');
  tabs.innerHTML = '';
  const hasQuiz = quizQuestions.length > 0;
  if (hasQuiz) {
    const b = document.createElement('button');
    b.setAttribute('role', 'tab');
    b.dataset.key = QUIZ_KEY;
    b.className = 'tab-quiz';
    b.textContent = t('exam.quizTab');
    b.addEventListener('click', () => selectTool(QUIZ_KEY));
    tabs.append(b);
  }
  keys.forEach((k, i) => {
    const b = document.createElement('button');
    b.setAttribute('role', 'tab');
    b.dataset.key = k;
    b.textContent = tools[i].name;
    b.addEventListener('click', () => selectTool(k));
    tabs.append(b);
  });

  $('#tool-area').querySelector('.tool-empty')?.remove();
  if (hasQuiz && (currentKey === QUIZ_KEY || !panes.has(currentKey))) selectTool(QUIZ_KEY);
  else if (!keys.length) {
    currentKey = null;
    $('#tool-area').insertAdjacentHTML('beforeend',
      `<div class="tool-empty"><h2>${esc(t('exam.noToolsTitle'))}</h2><p>${esc(t('exam.noToolsText'))}</p></div>`);
  } else selectTool(panes.has(currentKey) ? currentKey : keys[0]);

  // Aviso al alumno de lo que ha cambiado (no la primera vez).
  if (toolsShown) {
    const before = new Set(toolsShown.map((x) => x.url)), after = new Set(tools.map((x) => x.url));
    const added = tools.filter((x) => !before.has(x.url)).map((x) => x.name);
    const removed = toolsShown.filter((x) => !after.has(x.url)).map((x) => x.name);
    const msg = [
      added.length ? t('exam.toolsAdded', { names: added.join(', ') }) : null,
      removed.length ? t('exam.toolsRemoved', { names: removed.join(', ') }) : null,
    ].filter(Boolean).join(' ');
    if (msg) showToast(msg);
  }
  toolsShown = tools;
}

// ---------- Monitor de foco ----------
// Fuente de verdad: document.hasFocus() + visibilityState, comprobados cada 500 ms.
// hasFocus() sigue siendo true cuando el foco está dentro de un iframe de esta página,
// así que usar la herramienta incrustada NO cuenta como salir. Los eventos blur/visibilitychange
// solo adelantan la comprobación para que sea inmediata.
// Además, el foco tiene que estar en algo nuestro: muchas extensiones de IA meten su chat dentro de
// la página (content script, iframe o shadow DOM) y escribir ahí no hace perder el foco a la página.
let pollTimer = null;
let ownFrames = new WeakSet();                // iframes de las herramientas que hemos creado nosotros
// Lo que trae el HTML va marcado con data-own; las extensiones añaden fuera. No vale tomar los hijos de <body> al
// arrancar: algunas (Sider: <chatgpt-sidebar>) meten su elemento antes de que se ejecute este módulo.
const OWN_ROOTS = [...document.body.querySelectorAll(':scope > [data-own]')];

/** El foco está en un elemento o iframe que no es de la página del examen (una extensión). */
function foreignFocus() {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return false;
  if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') return !ownFrames.has(el);
  return !OWN_ROOTS.some((root) => root.contains(el));
}
const monitoring = () => entered && examOpen();

// ---------- Elementos ajenos en la página ----------
// Las extensiones (chats de IA flotantes…) meten sus elementos fuera de lo que trae el HTML, como hijos de <body> o
// de <html>; nuestro código solo cambia lo de dentro de OWN_ROOTS. Aunque el alumno no llegue a escribir en ellos,
// cada uno se registra una vez (foreign_element, en ámbar en el panel; no es incidencia). Se comprueba en cada sondeo.
// No cuentan scripts y estilos, ni gestores de contraseñas y traductores (falsos positivos habituales).
const INERT_TAGS = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'TEMPLATE', 'BASE', 'TITLE']);
const BENIGN = /1password|onepassword|lastpass|bitwarden|dashlane|keeper|nordpass|proton-?pass|enpass|roboform|skiptranslate|goog-te/i;
const MAX_FOREIGN = 10; // por carga de la página: que una extensión que crea elementos sin parar no inunde el registro
const foreignSeen = new Set();
const foreignClass = (el) => (typeof el.className === 'string' ? el.className.trim() : '');
/** <etiqueta#id.clase>: lo que verá el profesor en el registro. */
const describeEl = (el) => `<${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${foreignClass(el) ? `.${foreignClass(el).split(/\s+/)[0]}` : ''}>`.slice(0, 120);
function isForeignEl(el) {
  if (INERT_TAGS.has(el.tagName) || el === document.head || el === document.body || OWN_ROOTS.includes(el)) return false;
  if (el.tagName === 'IFRAME' && el.src.includes('/__/auth/')) return false; // iframe de Firebase Auth
  return !BENIGN.test(`${el.tagName} ${el.id} ${foreignClass(el)} ${[...el.attributes].map((a) => a.name).join(' ')}`);
}
const foreignEls = () => [...document.documentElement.children, ...(document.body?.children || [])].filter(isForeignEl);
/**
 * Lo ajeno, descrito: los elementos de extensiones y, si un programa controla el navegador (Playwright, Selenium,
 * agentes de IA que lo manejan), WEBDRIVER. navigator.webdriver no lo ve si el agente se conecta a un Chrome normal
 * abierto con depuración remota.
 */
const foreignList = () => [...new Set([...(navigator.webdriver === true ? [WEBDRIVER] : []), ...foreignEls().map(describeEl)])];
function checkForeign() {
  for (const what of foreignList()) {
    if (foreignSeen.size >= MAX_FOREIGN) break;
    if (foreignSeen.has(what)) continue;
    foreignSeen.add(what);
    sendEvent('foreign_element', { what });
    if (!notice) showToast(t('alert.foreign'));
  }
}

function startMonitoring() {
  if (pollTimer) return;
  pollTimer = setInterval(check, POLL_MS);
}
function stopMonitoring() {
  clearInterval(pollTimer); pollTimer = null;
  if (away) endAway(false);
  setAwayTitle(false);
  notice = null;
  if (exam) renderNotice();
  if (document.querySelector('#toast')) hideToast();
  $('#fs-banner').hidden = true;
}

function check() {
  if (!monitoring()) return;
  checkForeign();
  const visible = document.visibilityState === 'visible';
  const foreign = visible && document.hasFocus() && foreignFocus();
  const focused = visible && document.hasFocus() && !foreign;
  if (!focused && !away && Date.now() - toolChangeAt < 1000) return; // ver removePane()
  if (!focused && !away) startAway(!visible ? 'hidden' : foreign ? 'extension' : 'blur');
  else if (focused && away) endAway(true);
}

function startAway(reason) {
  away = { since: Date.now(), reason };
  sendEvent('away_start', { reason });
  setAwayTitle(true);
}

function endAway(showNotice) {
  const durationMs = Math.min(Date.now() - away.since, 86_400_000);
  sendEvent('away_end', { reason: away.reason, durationMs });
  away = null;
  setAwayTitle(false);
  if (showNotice) {
    const infraction = durationMs >= exam.toleranceMs;
    notice = { ...notice, awayMs: durationMs, infraction: infraction || !!notice?.infraction };
    renderNotice();
  }
}

// ---------- Aviso al volver ----------
// Siempre se le dice al alumno cuánto ha estado fuera. Si no llega a la tolerancia, basta un aviso
// discreto que se cierra solo; si es incidencia o ha salido de pantalla completa, un diálogo.
let notice = null; // { awayMs?, infraction?, fsExit? } hasta que el alumno lo cierra
let toastTimer = null;
const fsSupported = () => !!document.documentElement.requestFullscreen;

function renderNotice() {
  if (!notice) { $('#alert').hidden = true; return; }
  const { awayMs, infraction, fsExit, resumed } = notice;
  if (!infraction && !fsExit && !resumed) { // fuera menos de la tolerancia
    notice = null;
    $('#alert').hidden = true;
    showToast(t('alert.short', { dur: fmtDur(awayMs), tol: fmtDur(exam.toleranceMs), total: fmtDur(awayTotalMs()) }));
    return;
  }
  hideToast();
  const lines = [];
  if (awayMs != null) lines.push(`<p class="alert-dur">${esc(t('alert.dur', { dur: fmtDur(awayMs) }))}</p>`);
  if (awayMs != null) lines.push(`<p><strong>${esc(t('alert.total', { dur: fmtDur(awayTotalMs()) }))}</strong></p>`);
  if (infraction) lines.push(`<p>${esc(exam.alertText)}</p>`);
  else if (awayMs != null) lines.push(`<p>${esc(t('alert.noInfraction', { tol: fmtDur(exam.toleranceMs) }))}</p>`);
  if (resumed) lines.push(`<p>${esc(t('alert.resumedText'))}</p>`);
  if (fsExit) lines.push(`<p>${esc(t(infraction ? 'alert.fsAlso' : 'alert.fsText'))}</p>`);
  lines.push(`<p>${esc(t('alert.canContinue'))}</p>`);
  $('#alert').className = `alert-overlay ${infraction ? 'bad' : 'warn'}`;
  $('#alert-title').textContent = t(infraction ? 'alert.title' : resumed ? 'alert.resumedTitle' : 'alert.fsTitle');
  $('#alert-body').innerHTML = lines.join('');
  $('#btn-alert-ok').textContent = t(needsFullscreen() ? 'alert.continueFs' : 'alert.continue');
  const wasHidden = $('#alert').hidden;
  $('#alert').hidden = false;
  if (wasHidden) $('#btn-alert-ok').focus();
}

/** El examen se hace en pantalla completa. */
const needsFullscreen = () => !!exam && fsSupported() && !document.fullscreenElement;

function showToast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 6000);
}
function hideToast() { clearTimeout(toastTimer); $('#toast').hidden = true; }

// El título cambia mientras está fuera: se ve en la barra de tareas y en la pestaña.
function setAwayTitle(on) { document.title = on ? t('title.away') : t('app.name'); }

document.addEventListener('visibilitychange', check);
window.addEventListener('blur', () => setTimeout(check, 50));
window.addEventListener('focus', check);
document.addEventListener('focusin', check); // el foco pasa a otro elemento de la página

document.addEventListener('fullscreenchange', () => {
  const out = !document.fullscreenElement;
  $('#fs-banner').hidden = !(out && monitoring());
  if (!out || !monitoring()) return;
  sendEvent('fullscreen_exit');
  notice = { ...notice, fsExit: true };
  renderNotice(); // si ha salido con Alt+Tab, lo verá al volver, junto con el tiempo fuera
});
$('#btn-fs').addEventListener('click', goFullscreen);

$('#btn-alert-ok').addEventListener('click', () => {
  const fs = needsFullscreen();
  notice = null;
  renderNotice();
  if (fs) goFullscreen(); // el clic del alumno permite pedir pantalla completa
});

// Cerrar o recargar la página: último aviso con sendBeacon a la API REST (el SDK no llega a enviarlo).
// Si falla, queda igualmente el 'disconnected' que registra el servidor al perder la conexión.
window.addEventListener('pagehide', () => {
  if (!monitoring() || !navigator.sendBeacon) return;
  const url = be.eventRestUrl(session.examId);
  if (url) navigator.sendBeacon(url, new Blob([be.restEventBody({ type: 'page_leave', clientTs: serverNow() })], { type: 'text/plain' }));
});

// ---------- Reloj y fin automático ----------
// Al agotarse el tiempo empieza la cortesía (se avisa una vez); al terminar esta, deja de supervisar.
// El profesor puede cambiar la duración en cualquier momento: todo se recalcula con cada tic.
let timeUpNotified = false;
let wasOver = false;
setInterval(() => {
  if (!exam?.startedAt || exam.status !== 'active') return;
  const now = serverNow();
  const left = examEndsAt(exam) - now;
  if (monitoring()) renderAwayTotal();
  const el = $('#bar-clock');
  el.textContent = left > 0 ? fmtClock(left) : t('exam.grace', { time: fmtClock(examClosesAt(exam) - now) });
  el.classList.toggle('low', left < 5 * 60_000);
  if (left > 0) timeUpNotified = false;
  else if (!timeUpNotified && monitoring()) {
    timeUpNotified = true;
    showToast(t('exam.timeUpToast', { dur: fmtDur(GRACE_MS) }));
  }
  const over = timeOver();
  if (over === wasOver) return;
  wasOver = over;
  presence?.setActive(examOpen());
  render(); // detiene la supervisión antes de salir de pantalla completa
  if (over && document.fullscreenElement) document.exitFullscreen().catch(() => {});
}, 250);

$('#btn-leave').addEventListener('click', resetSession);

// ---------- Idioma ----------
mountLangSwitch();
mountFooter();
document.addEventListener('langchange', () => {
  render();
  if (notice) renderNotice();
  if (monitoring()) { panes.forEach(renderPaneTexts); syncToolsEmptyText(); }
  quizView?.renderTexts();
  const qt = document.querySelector('.tab-quiz');
  if (qt) qt.textContent = t('exam.quizTab');
  setAwayTitle(!!away);
  const pill = $('#bar-conn');
  if (pill.dataset.online) pill.textContent = t(pill.dataset.online === 'true' ? 'conn.online' : 'conn.offline');
});
// Durante el examen no se reconstruyen los iframes (se perdería el trabajo): solo los textos.
function syncToolsEmptyText() {
  const el = $('#tool-area').querySelector('.tool-empty');
  if (el) el.innerHTML = `<h2>${esc(t('exam.noToolsTitle'))}</h2><p>${esc(t('exam.noToolsText'))}</p>`;
}

// ---------- Arranque ----------
(async function boot() {
  setAwayTitle(false);
  render();
  if (!session) return;
  const user = await be.ready();
  const me = user && await be.getMyStudent(session.examId).catch(() => 'offline');
  if (!me) { resetSession(); return; }
  if (me !== 'offline' && me.num !== session.num) {
    session = { ...session, num: me.num };
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }
  submittedAt = Number(localStorage.getItem(submitKey())) || await be.getMySubmission(session.examId);
  if (!submittedAt && localStorage.getItem(enteredKey())) { entered = true; resuming = true; }
  startSession();
})();
