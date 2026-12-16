import { $, esc, fmtDateTime, mountFooter } from '../common.js';
import { t, mountLangSwitch } from '../i18n/index.js';
import { createBackend } from '../backend.js';
import { mountSignIn } from '../signin.js';
import { ADMIN_CONTACT } from '../version.js';

const be = createBackend();
const DEFAULT_DURATION_MIN = 90; // como antes en el formulario; se cambia en «Datos generales»
const DEFAULT_TOLERANCE_MS = 3000;
let myExams = [];
let access = null;     // { admin, approved, request }
let stopAccess = null;

// ---------- Acceso ----------
// Para crear exámenes hace falta que el administrador apruebe la cuenta (lo exigen las reglas).
function showState(state) {
  for (const s of ['loading', 'signin', 'pending', 'teacher']) $(`#${s}`).hidden = s !== state;
}

be.onUser((user) => {
  stopAccess?.(); stopAccess = null; access = null;
  const teacher = be.isTeacher(user);
  $('#user-email').hidden = $('#btn-signout').hidden = !teacher;
  $('#admin-link').hidden = true;
  if (!teacher) return showState('signin');
  $('#user-email').textContent = user.email || '';
  showState('loading');
  stopAccess = be.watchAccess(async (st) => {
    const wasApproved = access?.approved;
    access = st;
    $('#admin-link').hidden = !st.admin;
    if (!st.approved) { renderPending(); return showState('pending'); }
    showState('teacher');
    if (!wasApproved) {
      try { myExams = await be.listMyExams(); } catch { myExams = []; }
      renderMyExams();
    }
  });
});

function renderPending() {
  const req = access?.request;
  $('#pending-text').textContent = req
    ? t('access.requested', { email: req.email, date: fmtDateTime(req.requestedAt), admin: ADMIN_CONTACT })
    : t('access.needed', { email: be.currentUser()?.email || '', admin: ADMIN_CONTACT });
  $('#btn-request').hidden = !!req;
}

$('#btn-request').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  const errEl = $('#pending-error');
  errEl.hidden = true;
  btn.disabled = true;
  try { await be.requestAccess(); } catch (err) {
    errEl.textContent = t(`err.${err.code || 'network'}`);
    errEl.hidden = false;
  } finally { btn.disabled = false; }
});

mountSignIn($('#signin-box'), be);
$('#btn-signout').addEventListener('click', () => be.signOut());

// ---------- Vistas ----------
// La página abre en la lista de exámenes; «Nuevo examen» lleva a #nuevo (así funciona el botón Atrás).
const creating = () => location.hash === '#nuevo';
function showView() {
  $('#my-exams').hidden = creating();
  $('#create-form').hidden = !creating();
  document.title = `${t(creating() ? 'create.title' : 'create.myExams')} | ${t('app.name')}`;
  window.scrollTo(0, 0);
  if (creating()) $('#f-name').focus();
}
window.addEventListener('hashchange', showView);

// ---------- Mis exámenes ----------
// Los que están en espera salen primero (listMyExams): se preparan antes y se empiezan en el aula.
const STATUS_PILL = { waiting: 'pen', active: 'ok', finished: '' };
function renderMyExams() {
  $('#my-exams-empty').hidden = !!myExams.length;
  $('#my-exams-list').innerHTML = myExams
    .map((e) => `<li><a href="panel.html?exam=${encodeURIComponent(e.id)}">${esc(e.name)}</a>
      ${e.status in STATUS_PILL ? `<span class="pill ${STATUS_PILL[e.status]}">${esc(t(`status.${e.status}`))}</span>` : ''}
      <span class="muted small">${esc(t('create.examLine', { date: fmtDateTime(e.createdAt) }))}</span></li>`)
    .join('');
}

// ---------- Formulario ----------
// Solo el nombre: el examen se crea en espera con valores por defecto y se prepara en su página
// (datos generales, herramientas y preguntas), la misma que se usa durante el examen.
$('#create-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#create-error');
  errEl.hidden = true;
  const name = $('#f-name').value.trim().slice(0, 120);
  if (!name) { errEl.textContent = t('err.exam_name_required'); errEl.hidden = false; return; }
  const btn = e.submitter; btn.disabled = true;
  try {
    const exam = await be.createExam({
      name, durationMin: DEFAULT_DURATION_MIN, tools: [],
      toleranceMs: DEFAULT_TOLERANCE_MS, alertText: t('create.alertDefault'),
    });
    location.replace(`panel.html?exam=${encodeURIComponent(exam.id)}`); // Atrás vuelve a la lista, no al formulario
  } catch (err) {
    errEl.textContent = t(`err.${err.code || 'network'}`); errEl.hidden = false;
  } finally { btn.disabled = false; }
});

// ---------- Idioma ----------
mountLangSwitch();
mountFooter();
showView();
document.addEventListener('langchange', () => {
  renderMyExams();
  if (access && !access.approved) renderPending();
  document.title = `${t(creating() ? 'create.title' : 'create.myExams')} | ${t('app.name')}`;
});
