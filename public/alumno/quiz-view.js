// Pestaña «Preguntas» del alumno: enunciados con sus datos, respuestas que se guardan al escribir.
// Los datos y el orden de las opciones salen de quiz.js (iguales a los que usa el panel para corregir).
// El alumno no ve la solución ni si ha acertado.
import { esc } from '../common.js';
import { t, locale } from '../i18n/index.js';
import { variantOf, fillText, parseAnswer } from '../quiz.js';

const fmtNum = (n) => (Number.isFinite(n) ? n.toLocaleString(locale(), { maximumFractionDigits: 10, useGrouping: false }) : '?');
const SAVE_DELAY_MS = 600;

/**
 * Monta la vista en `root`. save(qi, valor|null) → promesa que se resuelve cuando el servidor confirma.
 * Devuelve { setQuestions, setAnswers, setLocked, renderTexts, count }.
 */
export function mountQuizView(root, { examId, uid, save }) {
  let questions = [];
  let saved = {};        // respuestas confirmadas por el servidor: { índice: número }
  const pending = new Map(); // índice → temporizador de guardado
  const state = new Map();   // índice → 'saving' | 'saved' | 'invalid' | 'error'
  let locked = false;

  function render() {
    root.innerHTML = `<div class="quiz-sheet">
      <p class="quiz-intro small">${esc(t('qv.intro'))}</p>
      ${questions.map((q, i) => card(q, i)).join('')}
    </div>`;
    questions.forEach((q, i) => {
      if (q.type === 'mc') {
        const r = root.querySelector(`input[name="qv-${i}"][value="${saved[i]}"]`);
        if (r) r.checked = true;
      } else if (saved[i] != null) root.querySelector(`#qv-in-${i}`).value = fmtNum(saved[i]);
      renderState(i);
    });
    applyLock();
  }

  function card(q, i) {
    const { values, order } = variantOf(q, examId, uid, i);
    const text = esc(fillText(q.text, values, fmtNum)).replace(/\n/g, '<br>');
    const head = `<h3>${esc(t('quiz.title', { n: i + 1 }))} <span class="muted small">${esc(t('qv.points', { count: q.points, n: fmtNum(q.points) }))}</span></h3>
      <p class="qv-text">${text}</p>`;
    let body;
    if (q.type === 'mc') {
      body = `<div class="qv-options" role="radiogroup" aria-label="${esc(t('quiz.title', { n: i + 1 }))}">${order.map((o) => `
        <label class="qv-option"><input type="radio" name="qv-${i}" value="${o}" data-q="${i}"> <span>${esc(q.options[o])}</span></label>`).join('')}
      </div>`;
    } else {
      body = `<div class="qv-answer">
        <label for="qv-in-${i}" class="sr-only">${esc(t('qv.answer'))}</label>
        <input type="text" id="qv-in-${i}" inputmode="decimal" autocomplete="off" spellcheck="false" data-q="${i}" placeholder="${esc(t('qv.answerPh'))}">
        ${q.unit ? `<span class="qv-unit">${esc(q.unit)}</span>` : ''}
      </div>`;
    }
    return `<section class="qv-card" data-card="${i}">${head}${body}<p class="qv-state small" id="qv-st-${i}" aria-live="polite"></p></section>`;
  }

  function renderState(i) {
    const el = root.querySelector(`#qv-st-${i}`);
    if (!el) return;
    const st = state.get(i) || (saved[i] != null ? 'saved' : 'empty');
    el.dataset.state = st;
    el.textContent = st === 'empty' ? '' : t(`qv.state.${st}`);
  }

  function schedule(i, raw, delay) {
    clearTimeout(pending.get(i));
    const q = questions[i];
    const value = q.type === 'mc' ? Number(raw) : (String(raw).trim() === '' ? null : parseAnswer(raw));
    if (q.type !== 'mc' && String(raw).trim() !== '' && value == null) {
      state.set(i, 'invalid'); renderState(i); return;
    }
    state.set(i, 'saving'); renderState(i);
    pending.set(i, setTimeout(() => {
      pending.delete(i);
      save(i, value).then(() => {
        if (value == null) delete saved[i]; else saved[i] = value;
        state.delete(i); renderState(i);
      }, () => { state.set(i, 'error'); renderState(i); });
    }, delay));
  }

  root.addEventListener('input', (e) => {
    const i = Number(e.target.dataset.q);
    if (Number.isNaN(i) || locked) return;
    schedule(i, e.target.value, e.target.type === 'radio' ? 0 : SAVE_DELAY_MS);
  });
  root.addEventListener('change', (e) => { // al salir del campo, se guarda ya
    const i = Number(e.target.dataset.q);
    if (Number.isNaN(i) || locked || e.target.type === 'radio') return;
    if (pending.has(i)) schedule(i, e.target.value, 0);
  });

  function applyLock() {
    root.querySelectorAll('input').forEach((el) => { el.disabled = locked; });
  }

  return {
    /** Cambian las preguntas (llegan del servidor). Se vuelve a pintar todo. */
    setQuestions(list) {
      const same = JSON.stringify(list) === JSON.stringify(questions);
      questions = list;
      if (!same) render();
    },
    /** Respuestas guardadas en el servidor (al recargar la página se recuperan). */
    setAnswers(a) {
      saved = { ...a };
      questions.forEach((q, i) => {
        if (pending.has(i) || state.get(i) === 'invalid') return; // lo que está escribiendo manda
        if (q.type === 'mc') {
          const r = root.querySelector(`input[name="qv-${i}"][value="${saved[i]}"]`);
          if (r) r.checked = true;
        } else {
          const el = root.querySelector(`#qv-in-${i}`);
          if (el && document.activeElement !== el) el.value = saved[i] != null ? fmtNum(saved[i]) : '';
        }
        renderState(i);
      });
    },
    setLocked(on) { locked = on; applyLock(); },
    renderTexts: render,
    get count() { return questions.length; },
    /** Respuestas que aún no se han podido guardar (para avisar antes de entregar). */
    get unsaved() { return [...state.values()].filter((s) => s !== 'saved').length + pending.size; },
  };
}
