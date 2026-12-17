// Pestaña «Preguntas» del alumno: enunciados con sus datos, respuestas que se guardan al escribir.
// Los datos, el orden de las opciones y el de las preguntas salen de quiz.js (iguales a los que usa
// el panel para corregir). El alumno no ve la solución ni si ha acertado.
import { esc, fmtTime, fmtGrade } from '../common.js';
import { t, locale } from '../i18n/index.js';
import { variantOf, fillText, parseAnswer, gapParts, questionOrder } from '../quiz.js';

const fmtNum = (n) => (Number.isFinite(n) ? n.toLocaleString(locale(), { maximumFractionDigits: 10, useGrouping: false }) : '?');
const SAVE_DELAY_MS = 600;

/**
 * Monta la vista en `root`. save(ruta, valor|null) → promesa que se resuelve cuando el servidor
 * confirma; la ruta es el índice de la pregunta o, en huecos, 'pregunta/hueco'.
 * submit() → promesa: entrega las preguntas sin terminar el examen (botón al final de la hoja).
 * Devuelve { setQuestions, setShuffle, setAnswers, setLocked, setSubmitted, setGrade, renderTexts, count, unsaved }.
 */
export function mountQuizView(root, { examId, uid, save, submit }) {
  let questions = [];
  let shuffle = false;
  let saved = {};            // respuestas confirmadas: { pregunta: número | { hueco: texto } }
  const pending = new Map(); // ruta → temporizador de guardado
  const state = new Map();   // ruta → 'saving' | 'invalid' | 'error'
  let locked = false;
  let submittedAt = null;    // hora de entrega de las preguntas (desde ahí, solo lectura)
  const isLocked = () => locked || submittedAt != null;
  let gradeOn = false;        // el examen muestra la nota al entregar (meta.showGrade)
  let grade = null;           // { score, total } cuando el panel la ha calculado

  // Una «ruta» por casilla: '3' (numérica u opción múltiple) o '3/1' (hueco 1 de la pregunta 3).
  const savedAt = (path) => {
    const [qi, g] = path.split('/');
    return g == null ? saved[qi] : saved[qi]?.[g];
  };

  function render() {
    const order = questionOrder(questions.length, examId, uid, shuffle);
    root.innerHTML = `<div class="quiz-sheet">
      <p class="quiz-intro small">${esc(t('qv.intro'))}</p>
      ${order.map((qi, pos) => card(questions[qi], qi, pos)).join('')}
      <div class="qv-submit">
        <p class="qv-submitted" ${submittedAt ? '' : 'hidden'}>${submittedAt ? esc(t('qv.submitted', { time: fmtTime(submittedAt) })) : ''}</p>
        <p class="qv-grade grade-box" hidden></p>
        <div class="qv-ask" ${submittedAt ? 'hidden' : ''}>
          <button type="button" class="btn-primary qv-submit-btn">${esc(t('qv.submit'))}</button>
          <span class="small muted">${esc(t('qv.submitHint'))}</span>
        </div>
        <div class="qv-confirm" hidden role="group" aria-labelledby="qv-confirm-t">
          <p id="qv-confirm-t" class="strong">${esc(t('qv.submitAsk'))}</p>
          <p class="error qv-unsaved" hidden>${esc(t('submit.unsaved'))}</p>
          <p class="error qv-submit-err" hidden></p>
          <div class="row">
            <button type="button" class="btn-primary qv-yes">${esc(t('qv.submitYes'))}</button>
            <button type="button" class="qv-no">${esc(t('qv.submitNo'))}</button>
          </div>
        </div>
      </div>
    </div>`;
    questions.forEach((q, i) => { fill(q, i, true); renderState(i); });
    applyLock();
    renderGrade();
  }

  /** Tras entregar, la nota (o que llegará enseguida), si el examen la muestra. */
  function renderGrade() {
    const el = root.querySelector('.qv-grade');
    if (!el) return;
    el.hidden = !(gradeOn && submittedAt);
    el.textContent = grade ? t('qv.grade', { grade: fmtGrade(grade) }) : t('qv.gradePending');
    el.classList.toggle('pending', !grade);
  }

  // ---------- Entregar las preguntas (confirmación dentro de la página: confirm() saca de pantalla completa) ----------
  const $r = (sel) => root.querySelector(sel);
  /** Guarda ya lo pendiente y espera a que termine (como mucho unos segundos). */
  async function flush() {
    for (const [path, p] of [...pending]) { clearTimeout(p.timer); p.run(); }
    const until = Date.now() + 5000;
    while ([...state.values()].includes('saving') && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  }
  root.addEventListener('click', async (e) => {
    if (e.target.closest('.qv-submit-btn')) {
      if (isLocked()) return;
      $r('.qv-unsaved').hidden = state.size === 0;
      $r('.qv-submit-err').hidden = true;
      $r('.qv-ask').hidden = true;
      $r('.qv-confirm').hidden = false;
      $r('.qv-no').focus();
    } else if (e.target.closest('.qv-no')) {
      $r('.qv-confirm').hidden = true;
      $r('.qv-ask').hidden = false;
    } else if (e.target.closest('.qv-yes')) {
      const btn = e.target.closest('.qv-yes');
      btn.disabled = true;
      try {
        await flush();
        await submit();
        api.setSubmitted(Date.now()); // llegará también la hora del servidor
      } catch {
        const err = $r('.qv-submit-err');
        if (err) { err.textContent = t('qv.submitFailed'); err.hidden = false; }
      } finally { btn.disabled = false; }
    }
  });

  /** Pone en los campos lo guardado (sin pisar lo que el alumno está escribiendo, salvo `force`). */
  function fill(q, i, force) {
    if (q.type === 'mc') {
      const r = root.querySelector(`input[name="qv-${i}"][value="${saved[i]}"]`);
      if (r) r.checked = true;
      return;
    }
    root.querySelectorAll(`input[data-q="${i}"]`).forEach((el) => {
      const path = el.dataset.path;
      if (!force && (state.has(path) || document.activeElement === el)) return;
      const v = savedAt(path);
      el.value = v == null ? '' : typeof v === 'number' ? fmtNum(v) : v;
    });
  }

  function card(q, i, pos) {
    const { values, order } = variantOf(q, examId, uid, i);
    const label = esc(t('quiz.title', { n: pos + 1 }));
    const head = `<h3>${label} <span class="muted small">${esc(t('qv.points', { count: q.points, n: fmtNum(q.points) }))}</span></h3>`;
    const para = (s) => esc(fillText(s, values, fmtNum)).replace(/\n/g, '<br>');
    let body;
    if (q.type === 'gap') {
      let g = 0;
      body = `<p class="qv-text qv-gaps">${gapParts(q.text).map((p) => {
        if (p.text != null) return para(p.text);
        g += 1;
        return `<input type="text" class="qv-gap" data-q="${i}" data-path="${i}/${p.gap}" maxlength="200" autocomplete="off"
          spellcheck="false" aria-label="${esc(t('qv.gap', { q: pos + 1, n: g }))}">`;
      }).join('')}</p>`;
    } else if (q.type === 'mc') {
      body = `<p class="qv-text">${para(q.text)}</p>
        <div class="qv-options" role="radiogroup" aria-label="${label}">${order.map((o) => `
        <label class="qv-option"><input type="radio" name="qv-${i}" value="${o}" data-q="${i}" data-path="${i}"> <span>${esc(q.options[o])}</span></label>`).join('')}
      </div>`;
    } else {
      body = `<p class="qv-text">${para(q.text)}</p>
        <div class="qv-answer">
        <label for="qv-in-${i}" class="sr-only">${esc(t('qv.answer'))}</label>
        <input type="text" id="qv-in-${i}" inputmode="decimal" autocomplete="off" spellcheck="false" data-q="${i}" data-path="${i}" placeholder="${esc(t('qv.answerPh'))}">
        ${q.unit ? `<span class="qv-unit">${esc(q.unit)}</span>` : ''}
      </div>`;
    }
    return `<section class="qv-card" data-card="${i}">${head}${body}<p class="qv-state small" id="qv-st-${i}" aria-live="polite"></p></section>`;
  }

  /** Estado de una pregunta: el peor de sus casillas. */
  function renderState(i) {
    const el = root.querySelector(`#qv-st-${i}`);
    if (!el) return;
    const sts = [...state].filter(([p]) => p.split('/')[0] === String(i)).map(([, s]) => s);
    const has = saved[i] != null && (typeof saved[i] !== 'object' || Object.keys(saved[i]).length > 0);
    const st = ['error', 'invalid', 'saving'].find((s) => sts.includes(s)) || (has ? 'saved' : 'empty');
    el.dataset.state = st;
    el.textContent = st === 'empty' ? '' : t(`qv.state.${st}`);
  }

  function schedule(path, raw, delay) {
    clearTimeout(pending.get(path)?.timer);
    pending.delete(path);
    const [qs, g] = path.split('/');
    const i = Number(qs);
    const q = questions[i];
    const empty = String(raw).trim() === '';
    let value;
    if (q.type === 'mc') value = Number(raw);
    else if (q.type === 'gap') value = empty ? null : String(raw).trim().slice(0, 200);
    else {
      value = empty ? null : parseAnswer(raw);
      if (!empty && value == null) { state.set(path, 'invalid'); renderState(i); return; }
    }
    state.set(path, 'saving'); renderState(i);
    const run = () => {
      pending.delete(path);
      save(path, value).then(() => {
        if (g == null) {
          if (value == null) delete saved[i]; else saved[i] = value;
        } else {
          const obj = { ...(saved[i] || {}) };
          if (value == null) delete obj[g]; else obj[g] = value;
          saved[i] = obj;
        }
        if (!pending.has(path)) state.delete(path); // si ha vuelto a escribir, sigue «guardando»
        renderState(i);
      }, () => { if (!pending.has(path)) state.set(path, 'error'); renderState(i); });
    };
    pending.set(path, { timer: setTimeout(run, delay), run });
  }

  root.addEventListener('input', (e) => {
    const path = e.target.dataset.path;
    if (!path || isLocked()) return;
    schedule(path, e.target.value, e.target.type === 'radio' ? 0 : SAVE_DELAY_MS);
  });
  root.addEventListener('change', (e) => { // al salir del campo, se guarda ya
    const path = e.target.dataset.path;
    if (!path || isLocked() || e.target.type === 'radio') return;
    if (pending.has(path)) schedule(path, e.target.value, 0);
  });

  function applyLock() {
    root.querySelectorAll('input').forEach((el) => { el.disabled = isLocked(); });
    const ask = root.querySelector('.qv-submit');
    if (ask) ask.hidden = locked && !submittedAt; // con el examen cerrado no se ofrece entregar
  }

  const api = {
    /** Cambian las preguntas (llegan del servidor). Se vuelve a pintar todo. */
    setQuestions(list) {
      const same = JSON.stringify(list) === JSON.stringify(questions);
      questions = list;
      if (!same) render();
    },
    /** Orden de las preguntas: el del profesor o uno propio de cada alumno. */
    setShuffle(on) {
      if (!!on === shuffle) return;
      shuffle = !!on;
      render();
    },
    /** Respuestas guardadas en el servidor (al recargar la página se recuperan). */
    setAnswers(a) {
      saved = { ...a };
      questions.forEach((q, i) => { fill(q, i, false); renderState(i); });
    },
    setLocked(on) { locked = on; applyLock(); },
    /** Hora a la que entregó las preguntas (del servidor), o null. */
    setSubmitted(ts) {
      if (ts == null || submittedAt === ts) return;
      submittedAt = ts;
      render();
    },
    /** Si el examen muestra la nota y, cuando llega, la nota ({ score, total } o null). */
    setGrade(on, g) {
      gradeOn = !!on;
      grade = g || null;
      renderGrade();
    },
    get submitted() { return submittedAt != null; },
    renderTexts: render,
    get count() { return questions.length; },
    /** Respuestas que aún no se han podido guardar (para avisar antes de entregar). */
    get unsaved() { return state.size; },
  };
  return api;
}
