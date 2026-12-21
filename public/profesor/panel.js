import { $, esc, fmtClock, fmtDur, fmtTime, fmtHM, eventTime, isInfraction, isNotable, eventText, reasonText, mountFooter, extLabel,
  GRACE_MS, examEndsAt, examClosesAt, studentLabel, fmtNum } from '../common.js';
import { t, getLang, locale, mountLangSwitch } from '../i18n/index.js';
import { createBackend } from '../backend.js';
import { mountSignIn } from '../signin.js';
import { mountToolsEditor } from './tools-editor.js';
import { mountQuizEditor } from './quiz-editor.js';
import { gradeStudent, roundSig, normText } from '../quiz.js';
import { reviewHtml } from '../review.js';

const be = createBackend();
const examId = new URLSearchParams(location.search).get('exam');

// ---------- Estado ----------
let exam = null;
let clockOffset = 0;
let selectedId = null;
let stopWatch = null;
let quiz = { questions: [], key: [] }; // preguntas y clave (solo las lee el profesor)
let answers = null;                     // respuestas de todos: se cargan al finalizar el examen
let grades = null;                      // notas ya guardadas para los alumnos (con meta.showGrade)
let stopGrades = null;
const grading = new Set();              // alumnos cuya nota se está guardando (o falló: no se reintenta)
/** id -> { id, name, num, joinedAt, online, entered, away: {since, reason}|null, events: [] (orden cronológico) } */
const students = new Map();
let extMap = {};    // extensiones que ve cada alumno antes de entrar: { uid: '<a> <b>' }
let allowMap = {};  // a quién se le deja entrar con ellas: { uid: true }
/** Tiene una extensión metida en la página y aún no ha entrado. */
const extWaiting = (s) => (extMap[s.id] && !s.entered && exam?.status !== 'finished' && !s.submittedAt ? extMap[s.id] : null);
const extBlocked = (s) => !!extWaiting(s) && exam?.blockExtensions === true && !allowMap[s.id];

function showState(state) {
  $('#loading').hidden = state !== 'loading';
  $('#no-access').hidden = state !== 'no-access';
  $('#panel').hidden = state !== 'panel';
}

function upsertStudent(s) {
  if (!students.has(s.id)) students.set(s.id, { ...s, online: false, entered: false, away: null, events: [] });
  return students.get(s.id);
}

/** Inserta en orden cronológico y recalcula el estado: los eventos pueden llegar desordenados tras una reconexión. */
function applyEvent(ev) {
  const s = students.get(ev.studentId);
  if (!s || s.events.some((e) => e.id === ev.id)) return;
  const i = s.events.findIndex((e) => eventTime(e) > eventTime(ev));
  s.events.splice(i < 0 ? s.events.length : i, 0, ev);
  s.entered = s.events.some((e) => e.type === 'exam_enter');
  const sub = s.events.find((e) => e.type === 'exam_submit');
  s.submittedAt = sub ? eventTime(sub) : null;
  const qsub = s.events.find((e) => e.type === 'quiz_submit');
  s.quizSubmittedAt = qsub ? eventTime(qsub) : null;
  s.away = null;
  for (const e of s.events) {
    if (e.type === 'away_start') s.away = { since: eventTime(e), reason: e.reason };
    // exam_enter: volvió a entrar tras recargar sin que llegara el page_leave
    if (e.type === 'away_end' || e.type === 'page_leave' || e.type === 'exam_enter') s.away = null;
  }
}

/** Incidencias recientes de toda la clase, las más nuevas primero. */
const feed = () => [...students.values()].flatMap((s) => s.events.filter((e) => isNotable(e, exam)))
  .sort((a, b) => eventTime(b) - eventTime(a)).slice(0, 30);

// ---------- Acceso y suscripción ----------
if (!examId) showState('no-access');

be.onUser((user) => {
  if (!examId) return;
  if (!be.isTeacher(user)) { stopWatch?.(); stopWatch = null; return showState('no-access'); }
  $('#user-email').textContent = user.email || '';
  if (stopWatch) return;
  students.clear();
  stopWatch = be.watchExam(examId, {
    meta(m) {
      if (!m) { showState('no-access'); return; }
      const wasFinished = exam?.status === 'finished';
      exam = m;
      if (m.status === 'finished' && !wasFinished) loadAnswers();
      if (m.showGrade && !stopGrades) stopGrades = be.watchGrades(examId, (g) => { grades = g; syncGrades(); });
      showState('panel');
      renderHeader();
      renderAll();
    },
    student(s) { upsertStudent(s); renderAll(); },
    presence(id, online) { const s = students.get(id); if (s) { s.online = online; renderAll(); } },
    event(ev) { applyEvent(ev); renderAll(); },
    extensions(m) { extMap = m; renderAll(); },
    extAllowed(m) { allowMap = m; renderAll(); },
    error() { stopWatch?.(); stopWatch = null; showState('no-access'); },
  });
});

mountSignIn($('#signin-box'), be);

// ---------- Preguntas ----------
async function loadQuiz() {
  try { quiz = await be.getQuiz(examId); } catch { /* sin preguntas o sin conexión: la tabla sale sin nota */ }
  renderHeader();
  renderAll();
}
/**
 * Nota al alumno (meta.showGrade): en cuanto entrega el cuestionario o termina el examen, el panel corrige
 * sus respuestas y guarda solo la puntuación, que es lo único que puede leer. Las soluciones no salen de aquí.
 * Si el panel no estaba abierto, se hace al abrirlo.
 */
function syncGrades() {
  if (!exam?.showGrade || !grades || !quiz.questions.length) return;
  for (const s of students.values()) {
    if (!(s.quizSubmittedAt || s.submittedAt) || grades[s.id] || grading.has(s.id)) continue;
    grading.add(s.id);
    be.getAnswersOf(examId, s.id)
      .then((a) => {
        const g = gradeStudent(quiz.questions, quiz.key, a, examId, s.id);
        return be.setGrade(examId, s.id, { score: roundSig(g.score, 6), total: roundSig(g.total, 6) });
      })
      .then(() => grading.delete(s.id))
      .catch(() => {}); // sin permiso o sin datos: no se reintenta en bucle; al recargar el panel, sí
  }
}

async function loadAnswers() {
  if (!quiz.questions.length) await loadQuiz();
  if (!quiz.questions.length) return;
  try { answers = await be.getAnswers(examId); } catch { answers = null; }
  renderAll();
}
be.ready().then((u) => { if (u && be.isTeacher(u)) loadQuiz(); });

be.onServerOffset((ms) => { clockOffset = ms; });
be.onConnected((online) => { $('#p-conn').hidden = online; });

// ---------- Cabecera y acciones ----------
const joinUrl = () => new URL(`../alumno/?code=${exam.code}`, location.href).href;
const joinUrlShort = () => new URL('../alumno/', location.href).href.replace(/^https?:\/\//, '').replace(/\/$/, '');
const codeBoxes = (code) => [...code].map((d) => `<span>${d}</span>`).join('');

function renderHeader() {
  if (!exam) return;
  document.title = `${exam.name} | ${t('app.name')}`;
  $('#p-name').textContent = exam.name;
  const st = { waiting: ['status.waiting', 'pen'], active: ['status.active', 'ok'], finished: ['status.finished', ''] }[exam.status];
  $('#p-status').textContent = t(st[0]);
  $('#p-status').className = `pill ${st[1]}`;
  $('#p-meta').textContent = [
    t('panel.metaDuration', { min: exam.durationMin }),
    exam.status === 'active' ? t('panel.metaEnds', { time: fmtHM(examEndsAt(exam)), grace: fmtDur(GRACE_MS) }) : null,
    t('panel.metaTools', { count: exam.tools.length }),
    quiz.questions.length ? t('panel.metaQuestions', { count: quiz.questions.length }) : null,
    exam.toleranceMs ? t('panel.metaTolerance', { dur: fmtDur(exam.toleranceMs) }) : null,
    exam.blockExtensions === true ? t('panel.metaBlockExt') : null,
  ].filter(Boolean).join(', ');

  $('#btn-start').hidden = exam.status !== 'waiting';
  $('#btn-end').hidden = exam.status !== 'active';
  // En espera se edita todo con «Editar examen»; empezado, solo duración y herramientas.
  $('#btn-edit').hidden = exam.status !== 'waiting';
  $('#btn-quiz').hidden = exam.status !== 'waiting';
  if (exam.status !== 'waiting' && $('#quiz-dialog').open) $('#quiz-dialog').close();
  if (exam.status !== 'waiting' && $('#edit-dialog').open) $('#edit-dialog').close();
  $('#btn-duration').hidden = exam.status !== 'active';
  $('#btn-tools').hidden = exam.status === 'finished';
  // En espera, la página sirve para preparar el examen: cada botón es una sección, con lo que tiene.
  const waiting = exam.status === 'waiting';
  $('#p-prepare').hidden = !waiting;
  $('#btn-tools').textContent = waiting ? t('panel.toolsN', { count: exam.tools.length }) : t('panel.tools');
  $('#btn-quiz').textContent = t('panel.quizN', { count: quiz.questions.length });
  $('#tools-text').hidden = waiting; // el aviso de «los alumnos verán el cambio» es para el examen en marcha
  if (exam.status === 'finished' && $('#tools-dialog').open) $('#tools-dialog').close();
  $('#p-clock').hidden = exam.status !== 'active';
  $('#btn-project').hidden = exam.status === 'finished';
  document.querySelector('.join-strip').hidden = exam.status === 'finished';

  $('#p-code').innerHTML = codeBoxes(exam.code);
  $('#pr-code').innerHTML = codeBoxes(exam.code);
  $('#p-url').textContent = joinUrlShort();
  $('#pr-url').textContent = joinUrlShort();
  drawQr('#p-qr', 96); drawQr('#pr-qr', 320);
}

function drawQr(sel, size) {
  const el = $(sel);
  if (el.dataset.code === exam.code) return;
  if (!window.QRCode) { setTimeout(() => drawQr(sel, size), 300); return; } // la librería carga con defer
  el.innerHTML = '';
  new window.QRCode(el, { text: joinUrl(), width: size, height: size, correctLevel: window.QRCode.CorrectLevel.M });
  el.dataset.code = exam.code;
}

async function run(action) {
  try { await action(); } catch (err) { alert(t(`err.${err.code || 'network'}`)); }
}
$('#btn-start').addEventListener('click', () => run(() => be.startExam(exam.id)));
$('#btn-end').addEventListener('click', () => {
  if (confirm(t('panel.confirmEnd'))) run(() => be.finishExam(exam.id, exam.code));
});
$('#btn-duration').addEventListener('click', () => {
  const answer = prompt(t('panel.durationPrompt', { min: exam.durationMin }), String(exam.durationMin));
  if (answer == null) return;
  const min = Number(answer.trim());
  if (!Number.isInteger(min) || min < 1 || min > 600) { alert(t('err.duration_range')); return; }
  if (min !== exam.durationMin) run(() => be.setDuration(exam.id, min));
});
// Editar examen (solo en espera): nombre, duración, tolerancia y aviso.
const editDialog = $('#edit-dialog');
$('#btn-edit').addEventListener('click', () => {
  $('#e-name').value = exam.name;
  $('#e-duration').value = exam.durationMin;
  const sel = $('#e-tolerance'), sec = String(exam.toleranceMs / 1000);
  if (![...sel.options].some((o) => o.value === sec)) sel.add(new Option(fmtDur(exam.toleranceMs), sec));
  sel.value = sec;
  $('#e-alert').value = exam.alertText;
  $('#e-block-ext').checked = exam.blockExtensions === true;
  $('#edit-error').hidden = true;
  editDialog.showModal();
});
$('#edit-cancel').addEventListener('click', () => editDialog.close());
$('#edit-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#edit-error');
  const fail = (msg) => { errEl.textContent = msg; errEl.hidden = false; };
  errEl.hidden = true;
  const name = $('#e-name').value.trim().slice(0, 120);
  if (!name) return fail(t('err.exam_name_required'));
  const durationMin = Number($('#e-duration').value);
  if (!Number.isInteger(durationMin) || durationMin < 1 || durationMin > 600) return fail(t('err.duration_range'));
  const btn = e.submitter; btn.disabled = true;
  try {
    await be.editExam(exam.id, {
      name, durationMin,
      toleranceMs: Number($('#e-tolerance').value) * 1000,
      alertText: $('#e-alert').value.trim().slice(0, 300) || t('create.alertDefault'),
      blockExtensions: $('#e-block-ext').checked,
    });
    editDialog.close();
  } catch (err) {
    fail(t(`err.${err.code || 'network'}`));
  } finally { btn.disabled = false; }
});

// Duplicar: mismo examen (configuración, herramientas y preguntas) con otro código, en espera.
// Sirve para repetir un examen o una prueba corta de clase sin montarla desde cero.
$('#btn-duplicate').addEventListener('click', async () => {
  const name = prompt(t('panel.duplicatePrompt'), t('panel.copyName', { name: exam.name }));
  if (name == null || !name.trim()) return;
  const btn = $('#btn-duplicate'); btn.disabled = true;
  try {
    const copyName = name.trim().slice(0, 120);
    const created = await be.duplicateExam(exam.id, copyName);
    // Se queda en este examen (por si se quiere borrar después de copiarlo); la copia, a un clic.
    const box = $('#dup-done');
    box.innerHTML = `${esc(t('panel.duplicated', { name: copyName }))}
      <a href="panel.html?exam=${encodeURIComponent(created.id)}">${esc(t('panel.openCopy'))}</a>`;
    box.hidden = false;
  } catch (err) {
    alert(t(`err.${err.code || 'network'}`));
  } finally { btn.disabled = false; }
});

// Preguntas (solo en espera: una vez empezado, cambiarlas cambiaría lo que ya han visto los alumnos).
const quizDialog = $('#quiz-dialog');
// Al exportar: «cuestionario-termodinamica-parcial-1.json» (nombre del examen sin tildes ni signos).
const fileSlug = (s) => String(s).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
const quizEditor = mountQuizEditor($('#quiz-editor'), { fileName: () => `${t('quiz.fileName')}-${fileSlug(exam?.name || '')}` });
$('#btn-quiz').addEventListener('click', async () => {
  $('#quiz-error').hidden = true;
  try { quiz = await be.getQuiz(examId); } catch { /* se edita lo que ya había */ }
  quizEditor.setQuiz({ ...quiz, shuffle: !!exam.shuffle, showGrade: !!exam.showGrade, showSolutions: !!exam.showSolutions });
  quizDialog.showModal();
});
$('#quiz-cancel').addEventListener('click', () => quizDialog.close());
$('#quiz-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#quiz-error');
  errEl.hidden = true;
  const q = quizEditor.read();
  if (q.error) { errEl.textContent = q.error; errEl.hidden = false; return; }
  const btn = e.submitter; btn.disabled = true;
  try {
    await be.setQuiz(exam.id, q);
    quiz = q;
    quizDialog.close();
    renderHeader();
  } catch (err) {
    errEl.textContent = t(`err.${err.code || 'network'}`);
    errEl.hidden = false;
  } finally { btn.disabled = false; }
});

// Herramientas: los alumnos reciben el cambio al momento (las que siguen igual no se recargan).
const toolsDialog = $('#tools-dialog');
const toolsEditor = mountToolsEditor($('#tools-editor'), be);
$('#btn-tools').addEventListener('click', () => {
  toolsEditor.watchFavorites();
  toolsEditor.setTools(exam.tools);
  $('#tools-error').hidden = true;
  toolsDialog.showModal();
});
$('#tools-cancel').addEventListener('click', () => toolsDialog.close());
$('#tools-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#tools-error');
  errEl.hidden = true;
  const { tools, error } = toolsEditor.read();
  if (error) { errEl.textContent = error; errEl.hidden = false; return; }
  const same = JSON.stringify(tools) === JSON.stringify(exam.tools.map(({ name, url }) => ({ name, url })));
  const btn = e.submitter; btn.disabled = true;
  try {
    if (!same) await be.setTools(exam.id, tools);
    toolsDialog.close();
  } catch (err) {
    errEl.textContent = t(`err.${err.code || 'network'}`);
    errEl.hidden = false;
  } finally { btn.disabled = false; }
});
$('#btn-delete').addEventListener('click', () => {
  // Con preguntas, borrar el examen borra también las respuestas: que descargue antes lo que necesite.
  if (!confirm(t(quiz.questions.length && exam.status !== 'waiting' ? 'panel.confirmDeleteQuiz' : 'panel.confirmDelete'))) return;
  run(async () => {
    stopWatch?.(); stopWatch = null;
    await be.deleteExam(exam);
    location.href = './';
  });
});

$('#btn-project').addEventListener('click', () => {
  $('#projector').hidden = false;
  document.documentElement.requestFullscreen?.().catch(() => {});
});
const closeProjector = () => { $('#projector').hidden = true; if (document.fullscreenElement) document.exitFullscreen(); };
$('#pr-close').addEventListener('click', closeProjector);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#projector').hidden) closeProjector(); });

// ---------- CSV (se genera en el navegador) ----------
function downloadCsv(rows, name) {
  const sep = getLang() === 'es' ? ';' : ','; // Excel en español espera ';'
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = '\uFEFF' + rows.map((r) => r.map(cell).join(sep)).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `${name}-${exam.code}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

$('#btn-csv').addEventListener('click', () => {
  const fmt = (ms) => new Date(ms).toLocaleString(locale());
  const rows = [[t('csv.num'), t('csv.student'), t('csv.event'), t('csv.type'), t('csv.time'), t('csv.duration'), t('csv.reason'), t('csv.infraction')]];
  const all = [...students.values()].flatMap((s) => s.events.map((e) => ({ s, e })))
    .sort((a, b) => eventTime(a.e) - eventTime(b.e));
  for (const { s, e } of all) {
    rows.push([s.name, eventText(e), e.type, fmt(eventTime(e)),
      e.durationMs != null ? (e.durationMs / 1000).toFixed(1) : '',
      e.type.startsWith('away') ? reasonText(e.reason) : '', isInfraction(e, exam) ? t('csv.yes') : '']);
    rows[rows.length - 1].unshift(s.num ?? '');
  }
  downloadCsv(rows, t('csv.file'));
});

// ---------- Estado derivado de cada alumno ----------
function summarize(s) {
  const now = Date.now() + clockOffset;
  let infractions = s.events.filter((e) => isInfraction(e, exam)).length;
  let awayMs = s.events.filter((e) => e.type === 'away_end').reduce((a, e) => a + (e.durationMs || 0), 0);
  // Una salida sin away_end no puede durar más que el examen: tras el cierre o la entrega no llegan eventos.
  const until = Math.min(now, exam?.endedAt ?? Infinity, examClosesAt(exam) ?? Infinity, s.submittedAt ?? Infinity);
  const awayNow = s.away ? Math.max(0, until - s.away.since) : 0;
  awayMs += awayNow;
  // La salida en curso cuenta en cuanto pasa la tolerancia: si el examen termina con el alumno fuera, no llega away_end.
  if (s.away && awayNow >= (exam?.toleranceMs || 0)) infractions++;

  let cls = '', label = t('st.waiting'), pill = 'pen';
  if (s.submittedAt) { cls = 'st-done'; label = t('st.submitted', { time: fmtTime(s.submittedAt) }); pill = 'ok'; }
  else if (exam?.status === 'finished') { label = t('st.finished'); pill = ''; }
  else if (!s.online) { cls = 'st-off'; label = t('st.offline'); pill = 'warn'; }
  else if (s.away) {
    const long = awayNow >= (exam?.toleranceMs || 0);
    cls = long ? 'st-away' : 'st-away-short';
    label = t(long ? 'st.awayLong' : 'st.awayShort', { dur: fmtDur(awayNow) }); pill = long ? 'bad pulse' : 'warn';
  } else if (s.entered && exam?.status === 'active') { cls = 'st-ok'; label = t('st.in'); pill = 'ok'; }
  else if (exam?.status === 'active') { label = t('st.notEntered'); pill = 'warn'; }
  const foreign = [...new Set(s.events.filter((e) => e.type === 'foreign_element').map((e) => e.what || '?'))];
  return { infractions, awayMs, awayNow, cls, label, pill, foreign };
}

// ---------- Qué tarjetas se muestran ----------
// El panel se puede proyectar: el desplegable elige qué grupo ve la clase. Cada filtro recibe { s, sum }.
const FILTERS = {
  all: () => true,
  // Lo que pide que el profesor se acerque: fuera, sin conexión, sin entrar o con alguna incidencia.
  attention: (x) => !x.s.submittedAt && (FILTERS.away(x) || FILTERS.offline(x) || FILTERS.notEntered(x) || FILTERS.flagged(x) ||
    x.sum.foreign.length > 0 || !!extWaiting(x.s)),
  away: ({ s }) => !s.submittedAt && !!s.away && exam?.status !== 'finished',
  // También quien está fuera ahora más de la tolerancia, aunque la incidencia no se registra hasta que vuelve.
  flagged: ({ sum }) => sum.infractions > 0 || sum.cls === 'st-away',
  offline: ({ s }) => !s.submittedAt && !s.online && exam?.status !== 'finished',
  notEntered: ({ s }) => exam?.status === 'active' && !s.submittedAt && !s.entered,
  in: ({ s }) => !s.submittedAt && s.entered && s.online && !s.away,
  done: ({ s }) => !!s.submittedAt,
};
const FILTER_KEY = 'examMonitor.panelFiltro';
const LOG_KEY = 'examMonitor.panelRegistro';
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* sin almacenamiento: no se recuerda */ } },
};
if (FILTERS[store.get(FILTER_KEY)]) $('#filter').value = store.get(FILTER_KEY);
$('#log-box').open = store.get(LOG_KEY) === 'open';

// ---------- Resultados (examen finalizado) ----------
/** Resumen de un alumno para la tabla y su CSV. Los tiempos que no aplican son null. */
function results(s) {
  const sum = summarize(s);
  const enter = s.events.find((e) => e.type === 'exam_enter');
  const closedAt = Math.min(exam.endedAt ?? Infinity, examClosesAt(exam) ?? Infinity);
  const end = s.submittedAt ?? (Number.isFinite(closedAt) ? closedAt : Date.now() + clockOffset);
  const inExamMs = enter ? Math.max(0, end - eventTime(enter)) : null;
  const count = (type) => s.events.filter((e) => e.type === type).length;
  return {
    s, sum,
    result: s.submittedAt ? 'submitted' : enter ? 'notSubmitted' : 'notStarted',
    enteredAt: enter ? eventTime(enter) : null,
    submittedAt: s.submittedAt,
    quizSubmittedAt: s.quizSubmittedAt,
    inExamMs,
    awayMs: enter ? sum.awayMs : null,
    awayPct: inExamMs ? Math.min(100, Math.round((100 * sum.awayMs) / inExamMs)) : null, // durationMs es del reloj del alumno
    exits: count('away_start'),
    infractions: sum.infractions,
    fullscreen: count('fullscreen_exit'),
    disconnects: count('disconnected'),
    foreign: sum.foreign.length,
    grade: answers && quiz.questions.length ? gradeStudent(quiz.questions, quiz.key, answers[s.id], examId, s.id) : null,
  };
}

// Columnas de la tabla y del CSV. kind: cómo se muestra y se exporta cada valor.
const RESULT_ORDER = { submitted: 0, notSubmitted: 1, notStarted: 2 };
const COLS = [
  { key: 'num', label: 'res.num', kind: 'n', get: (r) => r.s.num ?? null },
  { key: 'name', label: 'res.student', kind: 'text', get: (r) => r.s.name },
  { key: 'result', label: 'res.result', kind: 'result', get: (r) => r.result },
  { key: 'enteredAt', label: 'res.entered', kind: 'time' },
  { key: 'submittedAt', label: 'res.submittedAt', kind: 'time' },
  { key: 'inExamMs', label: 'res.inExam', kind: 'dur' },
  { key: 'awayMs', label: 'res.away', kind: 'dur' },
  { key: 'awayPct', label: 'res.awayPct', kind: 'pct' },
  { key: 'exits', label: 'res.exits', kind: 'n' },
  { key: 'infractions', label: 'res.infractions', kind: 'n' },
  { key: 'fullscreen', label: 'res.fullscreen', kind: 'n' },
  { key: 'disconnects', label: 'res.disconnects', kind: 'n' },
  { key: 'foreign', label: 'res.foreign', kind: 'n' },
];
// Con preguntas, la nota va después del resultado (antes de las columnas de vigilancia).
const SCORE_COL = { key: 'score', label: 'res.score', kind: 'score', get: (r) => r.grade?.score ?? null };
const QUIZ_SUB_COL = { key: 'quizSubmittedAt', label: 'res.quizSubmitted', kind: 'time' };
const cols = () => (answers && quiz.questions.length ? [...COLS.slice(0, 3), SCORE_COL, ...COLS.slice(3, 4), QUIZ_SUB_COL, ...COLS.slice(4)] : COLS);
const colValue = (c, r) => (c.get ? c.get(r) : r[c.key]);

/** 83 s -> "0:01:23": en el CSV, siempre con horas, para que la hoja de cálculo no lo lea como h:mm. */
const hms = (ms) => {
  const s = Math.round(ms / 1000), pad = (n) => String(n).padStart(2, '0');
  return `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
};
function showValue(c, v) {
  if (v == null) return '—';
  switch (c.kind) {
    case 'time': return fmtTime(v);
    case 'dur': return fmtDur(v);
    case 'pct': return `${v} %`;
    case 'result': return t(`res.r.${v}`);
    case 'score': return `${fmtNum(roundSig(v, 4))} / ${fmtNum(roundSig(totalPoints(), 4))}`;
    default: return String(v);
  }
}
const totalPoints = () => quiz.questions.reduce((a, q) => a + (q.points || 0), 0);
function csvValue(c, v) {
  if (v == null) return '';
  if (c.kind === 'score') return fmtNum(roundSig(v, 6));
  switch (c.kind) {
    case 'time': return fmtTime(v);
    case 'dur': return hms(v);
    case 'result': return t(`res.r.${v}`);
    default: return v;
  }
}

// Orden de la tabla: por defecto, el número de orden; al pulsar una columna, por ella (otra vez, al revés).
let sortKey = 'num', sortDir = 1;
function sortedResults() {
  const col = cols().find((c) => c.key === sortKey) || COLS[0];
  const key = (r) => (col.kind === 'result' ? RESULT_ORDER[r.result] : colValue(col, r));
  return [...students.values()].map(results).sort((a, b) => {
    const x = key(a), y = key(b);
    if (x == null || y == null) return (x == null) - (y == null); // los vacíos, siempre al final
    const d = typeof x === 'string' ? x.localeCompare(y, locale(), { sensitivity: 'base' }) : x - y;
    return d * sortDir || (a.s.num ?? Infinity) - (b.s.num ?? Infinity);
  });
}

function renderResults() {
  const rows = sortedResults();
  const n = (r) => rows.filter(r).length;
  setText($('#res-summary'), [
    t('res.sumStudents', { count: rows.length }),
    ...[['res.sumSubmitted', n((r) => r.result === 'submitted')], ['res.sumNotSubmitted', n((r) => r.result === 'notSubmitted')],
      ['res.sumNotStarted', n((r) => r.result === 'notStarted')], ['res.sumFlagged', n((r) => r.infractions > 0)]]
      .filter(([, count]) => count).map(([k, count]) => t(k, { count })),
  ].join(' · '));
  setHtml($('#res-legend'), ['res.legInExam', 'res.legAway', 'res.legExits', 'res.legInfractions', 'res.legDisconnects', 'res.legHow']
    .map((k) => `<li>${esc(t(k, { tol: fmtDur(exam.toleranceMs || 0) }))}</li>`).join(''));
  setHtml($('#res-head'), cols().map((c) => `
    <th class="${c.kind === 'text' || c.kind === 'result' ? '' : 'n'}"${c.key === sortKey ? ` aria-sort="${sortDir > 0 ? 'ascending' : 'descending'}"` : ''}>
      <button data-sort="${c.key}">${esc(t(c.label))}${c.key === sortKey ? (sortDir > 0 ? ' ↑' : ' ↓') : ''}</button></th>`).join('')
    + (answers && quiz.questions.length ? `<th><span class="sr-only">${esc(t('rv.open'))}</span></th>` : ''));
  const cls = (c, r) => {
    if (c.kind === 'result') return { submitted: 'ok', notSubmitted: 'warn', notStarted: '' }[r.result];
    if (c.key === 'infractions' && r.infractions) return 'n bad';
    if (colValue(c, r) === 0 && c.key !== 'num') return 'n zero'; // los ceros, en gris: se ve antes quién tiene algo
    return c.kind === 'text' ? '' : 'n';
  };
  setHtml($('#res-body'), rows.map((r) => `
    <tr data-id="${esc(r.s.id)}" aria-selected="${r.s.id === selectedId}">
      ${cols().map((c) => `<td class="${cls(c, r)}">${esc(showValue(c, colValue(c, r)))}</td>`).join('')}
      ${r.grade ? `<td><button type="button" class="btn-quiet small" data-review="${esc(r.s.id)}">${esc(t('rv.open'))}</button></td>` : ''}</tr>`).join(''));
  $('#btn-review-all').hidden = !(answers && quiz.questions.length);
}

// ---------- Hojas de revisión (con preguntas) ----------
const reviewDialog = $('#review-dialog');
function sheetFor(r) {
  return reviewHtml({ exam, quiz, student: r.s, answers: answers?.[r.s.id], grade: r.grade,
    times: { submittedAt: r.s.submittedAt, quizSubmittedAt: r.s.quizSubmittedAt } });
}
function openReview(rows) {
  $('#review-body').innerHTML = rows.map(sheetFor).join('');
  reviewDialog.showModal();
  reviewDialog.scrollTop = 0;
}
// En la tabla, el botón no debe abrir además el registro del alumno (clic en la fila).
$('#res-body').addEventListener('click', (e) => {
  const id = e.target.closest('[data-review]')?.dataset.review;
  if (!id) return;
  e.stopPropagation();
  const r = sortedResults().find((x) => x.s.id === id);
  if (r?.grade) openReview([r]);
});
$('#btn-review-all').addEventListener('click', () => openReview(sortedResults().filter((r) => r.grade)));
$('#review-close').addEventListener('click', () => reviewDialog.close());
$('#review-print').addEventListener('click', () => window.print());

$('#res-head').addEventListener('click', (e) => {
  const key = e.target.closest('[data-sort]')?.dataset.sort;
  if (!key) return;
  if (key === sortKey) sortDir = -sortDir; else { sortKey = key; sortDir = 1; }
  renderResults();
});
$('#btn-csv-results').addEventListener('click', () => {
  const rows = sortedResults();
  // Con preguntas, además: por cada una, la respuesta del alumno, la solución con sus datos y los puntos.
  const qs = answers ? quiz.questions : [];
  const one = (v) => (v == null || Number.isNaN(v) ? '' : typeof v === 'number' ? fmtNum(roundSig(v, 6)) : String(v));
  const show = (q, v) => {
    if (v == null) return '';
    if (q.type === 'mc') return Number.isInteger(v) ? (q.options[v] ?? '') : '';
    if (q.type === 'gap') { // un valor por hueco, separados por « | »
      const n = (q.text.match(/\[\[\d+\]\]/g) || []).length;
      return Array.from({ length: n }, (_, j) => one(v[j])).join(' | ');
    }
    return one(v);
  };
  const head = [...cols().map((c) => t(c.label)),
    ...qs.flatMap((_, i) => ['res.qAnswer', 'res.qSolution', 'res.qPoints'].map((k) => t(k, { n: i + 1 })))];
  const body = rows.map((r) => [...cols().map((c) => csvValue(c, colValue(c, r))),
    ...qs.flatMap((q, i) => { const it = r.grade?.items[i]; return [show(q, it?.answer), show(q, it?.expected), it ? fmtNum(roundSig(it.points, 4)) : '']; })]);
  downloadCsv([head, ...body], t('res.csvFile'));
});

// ---------- Render ----------
// ---------- Actualizar solo lo que cambia ----------
// El panel se repinta con cada evento y cada segundo mientras alguien está fuera. Si se rehiciera todo con innerHTML,
// el foco del teclado, la posición del lector de pantalla y la selección de texto se perderían a cada momento:
// cada nodo se toca solo si su contenido ha cambiado, y las tarjetas son elementos fijos por alumno.
const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };
function setHtml(el, html) {
  if (el._html === html) return;
  el._html = html;
  el.innerHTML = html;
}
const cardEls = new Map(); // id del alumno -> su <button class="card">
/** Deja en #grid estas tarjetas ({ id, cls, pressed, html }), en este orden, moviendo y tocando lo mínimo. */
function syncCards(cards) {
  const grid = $('#grid');
  const keep = new Set(cards.map((c) => c.id));
  for (const [id, el] of cardEls) if (!keep.has(id)) { el.remove(); cardEls.delete(id); }
  cards.forEach((c, i) => {
    let el = cardEls.get(c.id);
    if (!el) {
      el = document.createElement('button');
      el.dataset.id = c.id;
      cardEls.set(c.id, el);
    }
    const cls = `card ${c.cls}`.trim();
    if (el.className !== cls) el.className = cls;
    if (el.getAttribute('aria-pressed') !== String(c.pressed)) el.setAttribute('aria-pressed', String(c.pressed));
    setHtml(el, c.html);
    if (grid.children[i] !== el) grid.insertBefore(el, grid.children[i] || null);
  });
}

function renderAll() {
  if (!exam) return;
  syncGrades(); // llega una entrega (o el cuestionario): su nota, si el examen la muestra
  // Con el examen finalizado, la tabla de resultados sustituye a los contadores y las tarjetas.
  const finished = exam.status === 'finished';
  document.querySelector('.counters').hidden = finished;
  document.querySelector('.students').hidden = finished;
  $('#results').hidden = !finished;
  if (finished) renderResults();
  const list = [...students.values()].map((s) => ({ s, sum: summarize(s) }));
  const count = (f) => list.filter(FILTERS[f]).length;

  setText($('#c-joined'), String(list.length));
  setText($('#c-in'), String(count('in')));
  setText($('#c-away'), String(count('away')));
  setText($('#c-off'), String(count('offline')));
  setText($('#c-done'), String(count('done')));
  setText($('#c-flag'), String(count('flagged')));
  for (const opt of $('#filter').options) {
    const text = t('common.withCount', { label: t(`panel.f.${opt.value}`), count: count(opt.value) });
    if (opt.textContent !== text) opt.textContent = text; // solo si cambia: no molestar con el desplegable abierto
  }

  // Orden: fuera ahora, sin conexión, en el examen y, al final, quien ya ha terminado;
  // dentro de cada grupo, por nº de incidencias y luego por número de orden (o nombre si no lo hay).
  const rank = ({ s }) => (s.submittedAt ? 3 : s.away ? 0 : !s.online ? 1 : 2);
  list.sort((a, b) => rank(a) - rank(b) || b.sum.infractions - a.sum.infractions ||
    (a.s.num ?? Infinity) - (b.s.num ?? Infinity) || a.s.name.localeCompare(b.s.name, locale(), { sensitivity: 'base' }));

  // Nombres repetidos (sin mayúsculas, tildes ni espacios de más): el mismo alumno unido dos veces (otro navegador,
  // almacenamiento borrado) o dos alumnos que se llaman igual. Solo se avisa; el profesor lo comprueba en el aula.
  const byName = new Map();
  for (const { s } of list) {
    const k = normText(s.name);
    byName.set(k, [...(byName.get(k) || []), s]);
  }
  const dups = [...byName.values()].filter((g) => g.length > 1);
  const dupOf = new Map(dups.flatMap((g) => g.map((s) => [s.id, g])));
  const nums = (g) => g.map((s) => s.num).filter(Boolean).sort((a, b) => a - b).join(', ');
  $('#dup-names').hidden = !dups.length;
  setText($('#dup-names'), dups.length
    ? t('panel.dupNames', { count: dups.length, list: dups.map((g) => `${g[0].name} (${t('panel.dupNums', { nums: nums(g) })})`).join(' · ') })
    : '');

  const filter = $('#filter').value;
  const shown = list.filter(FILTERS[filter]);
  $('#grid-empty').hidden = list.length > 0;
  $('#grid-none').hidden = !list.length || shown.length > 0;
  setText($('#grid-none'), t('panel.noneInFilter', { filter: t(`panel.f.${filter}`) }));
  syncCards(shown.map(({ s, sum }) => ({ id: s.id, cls: sum.cls, pressed: s.id === selectedId, html: `
      <span class="c-name">${s.num ? `<span class="c-num">${s.num}</span>` : ''}${esc(s.name)}</span>
      <span class="c-line"><span class="pill ${sum.pill}">${esc(sum.label)}</span>
        ${sum.infractions ? `<span class="flags">${esc(t('panel.infractionsShort', { count: sum.infractions }))}</span>` : ''}</span>
      ${sum.awayMs ? `<span class="c-line"><span>${esc(t('panel.awayTotal'))}</span><span>${fmtDur(sum.awayMs)}</span></span>` : ''}
      ${extWaiting(s) ? `<span class="c-line small c-warn">${esc(t('panel.extWaiting', { what: extLabel(extWaiting(s)) }))} · ${esc(t(extBlocked(s) ? 'panel.extBlocked' : exam.blockExtensions === true ? 'panel.extAllowed' : 'panel.extNotBlocked'))}</span>` : ''}
      ${sum.foreign.length ? `<span class="c-line small c-warn">${esc(t('panel.foreignCard', { what: extLabel(sum.foreign.join(' ')) }))}</span>` : ''}
      ${dupOf.has(s.id) ? `<span class="c-line small c-warn">${esc(t('panel.dupCard', { nums: nums(dupOf.get(s.id).filter((x) => x !== s)) }))}</span>` : ''}
      ${s.quizSubmittedAt && !s.submittedAt ? `<span class="c-line small">${esc(t('panel.quizSubmitted', { time: fmtTime(s.quizSubmittedAt) }))}</span>` : ''}` })));

  const items = feed();
  $('#feed-empty').hidden = items.length > 0;
  setText($('#log-title'), t('common.withCount', { label: t('panel.feed'), count: items.length }));
  setHtml($('#feed'), items.map((e) => `
    <li><time>${fmtTime(eventTime(e))}</time>
      <span><button data-id="${esc(e.studentId)}">${esc(students.has(e.studentId) ? studentLabel(students.get(e.studentId)) : '?')}</button>
      <span class="${isInfraction(e, exam) ? 'inf' : 'soft'}">${esc(eventText(e))}</span></span></li>`).join(''));

  renderStudent();
}

function renderStudent() {
  const s = selectedId && students.get(selectedId);
  $('#side-student').hidden = !s;
  $('#side-feed').hidden = !!s;
  if (!s) return;
  const sum = summarize(s);
  $('#s-ext').hidden = !extBlocked(s);
  if (extBlocked(s)) setText($('#s-ext-text'), t('panel.extAsk', { what: extLabel(extWaiting(s)) }));
  setText($('#log-title'), t('panel.studentLog', { name: studentLabel(s) }));
  setText($('#s-summary'), t('panel.studentSummary', {
    time: fmtTime(s.joinedAt), count: sum.infractions, dur: fmtDur(sum.awayMs), state: sum.label.toLowerCase(),
  }));
  setHtml($('#s-log'), [...s.events].reverse().map((e) => `
    <li><time>${fmtTime(eventTime(e))}</time>
      <span class="${isInfraction(e, exam) ? 'inf' : isNotable(e, exam) ? 'soft' : ''}">${esc(eventText(e))}</span></li>`).join('')
    || `<li><span></span><span class="muted">${esc(t('panel.noEvents'))}</span></li>`);
}

// Dejar entrar con extensiones a un alumno que no puede desactivarlas (meta.blockExtensions).
$('#btn-allow-ext').addEventListener('click', () => { if (selectedId) run(() => be.allowExtensions(exam.id, selectedId)); });

// Pulsar una tarjeta (o un nombre del registro) abre abajo el registro de ese alumno; otra vez, lo cierra.
document.addEventListener('click', (e) => {
  const target = e.target.closest('[data-id]');
  if (!target) return;
  selectedId = target.dataset.id === selectedId ? null : target.dataset.id;
  renderAll();
  if (selectedId) {
    $('#log-box').open = true;
    $('#log-box').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
});
$('#s-close').addEventListener('click', () => { selectedId = null; renderAll(); });
$('#filter').addEventListener('change', () => { store.set(FILTER_KEY, $('#filter').value); renderAll(); });
$('#log-box').addEventListener('toggle', () => store.set(LOG_KEY, $('#log-box').open ? 'open' : 'closed'));

// Reloj, fin automático y contadores de "fuera ahora" en vivo. Agotado el tiempo empieza la cortesía;
// al terminar, el panel finaliza el examen (sin servidor propio, alguien tiene que hacerlo: el panel abierto,
// o el primero que se abra después). La duración puede cambiar en cualquier momento: se recalcula con cada tic.
let finishing = false;
setInterval(() => {
  if (!exam) return;
  if (exam.status === 'active' && exam.startedAt) {
    const now = Date.now() + clockOffset;
    const left = examEndsAt(exam) - now, closeIn = examClosesAt(exam) - now;
    const clock = $('#p-clock');
    clock.textContent = left > 0 ? fmtClock(left) : closeIn > 0 ? t('panel.grace', { time: fmtClock(closeIn) }) : t('panel.timeUp');
    clock.classList.toggle('grace', left <= 0);
    if (closeIn <= 0 && !finishing) {
      finishing = true;
      be.finishExam(exam.id, exam.code).catch(() => { finishing = false; }); // se reintenta en el siguiente tic
    }
  }
  if (exam.status !== 'finished' && [...students.values()].some((s) => s.away)) renderAll();
}, 1000);

// ---------- Idioma ----------
mountLangSwitch();
mountFooter();
document.addEventListener('langchange', () => { renderHeader(); renderAll(); });
