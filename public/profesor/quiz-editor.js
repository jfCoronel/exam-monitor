// Editor de preguntas del examen: numéricas (enunciado con variables, fórmula, tolerancia) y de opción
// múltiple. Lo usa «Cuestionario» del panel mientras el examen está en espera.
// Cada tarjeta se comprueba al escribir y enseña un ejemplo: los datos de un alumno cualquiera y su solución.
import { esc } from '../common.js';
import { t, applyI18n, locale } from '../i18n/index.js';
import {
  MAX_QUESTIONS, MAX_OPTIONS, MAX_VARS, variantOf, fillText, parseAnswer, checkQuestion, expectedFor, roundSig,
  splitGaps, joinGaps,
} from '../quiz.js';

/** Número para mostrar con la coma o el punto del idioma, sin separador de miles. */
export const fmtNum = (n) => (Number.isFinite(n)
  ? n.toLocaleString(locale(), { maximumFractionDigits: 10, useGrouping: false }) : '—');

const CARD_HTML = `
  <div class="q-head">
    <strong class="q-title"></strong>
    <select class="q-type" data-i18n-attr="aria-label:quiz.type">
      <option value="num" data-i18n="quiz.typeNum"></option>
      <option value="mc" data-i18n="quiz.typeMc"></option>
      <option value="gap" data-i18n="quiz.typeGap"></option>
    </select>
    <label class="q-inline"><span data-i18n="quiz.points"></span> <input type="text" inputmode="decimal" class="q-points" value="1"></label>
    <span class="q-tools">
      <button type="button" class="btn-quiet q-up" data-i18n-attr="title:quiz.up;aria-label:quiz.up">↑</button>
      <button type="button" class="btn-quiet q-down" data-i18n-attr="title:quiz.down;aria-label:quiz.down">↓</button>
      <button type="button" class="btn-quiet q-del" data-i18n="quiz.remove"></button>
    </span>
  </div>
  <div>
    <textarea class="q-text" maxlength="4000" rows="3" data-i18n-attr="aria-label:quiz.text"></textarea>
    <div class="q-help" data-type="num">
      <p class="q-example"><span class="strong" data-i18n="quiz.example"></span> <span data-i18n="quiz.exNum"></span></p>
      <p class="hint" data-i18n="quiz.howNum"></p>
    </div>
    <div class="q-help" data-type="mc">
      <p class="q-example"><span class="strong" data-i18n="quiz.example"></span> <span data-i18n="quiz.exMc"></span></p>
    </div>
    <div class="q-help" data-type="gap">
      <p class="q-example"><span class="strong" data-i18n="quiz.example"></span> <span data-i18n="quiz.exGap"></span></p>
      <p class="hint" data-i18n="quiz.howGap"></p>
    </div>
  </div>
  <div class="q-num stack">
    <div>
      <span class="small strong" data-i18n="quiz.vars"></span>
      <span class="hint" data-i18n="quiz.varsHint"></span>
      <div class="q-vars"></div>
      <button type="button" class="btn-quiet small q-add-var" data-i18n="quiz.addVar"></button>
    </div>
    <div class="q-answer">
      <label class="q-formula-l"><span data-i18n="quiz.formula"></span>
        <input type="text" class="q-formula" spellcheck="false" autocomplete="off" data-i18n-attr="placeholder:quiz.formulaPh"></label>
      <label class="q-unit-l"><span data-i18n="quiz.unit"></span> <input type="text" class="q-unit" maxlength="30"></label>
      <label><span data-i18n="quiz.tol"></span> <input type="text" inputmode="decimal" class="q-tol" value="1"></label>
    </div>
    <p class="hint" data-i18n="quiz.formulaHint"></p>
  </div>
  <div class="q-mc stack" hidden>
    <div>
      <span class="small strong" data-i18n="quiz.options"></span>
      <span class="hint" data-i18n="quiz.optionsHint"></span>
      <div class="q-opts"></div>
      <button type="button" class="btn-quiet small q-add-opt" data-i18n="quiz.addOption"></button>
    </div>
  </div>
  <div class="q-check small" aria-live="polite"></div>`;

const VAR_HTML = `
  <input type="text" class="v-name" maxlength="16" spellcheck="false" data-i18n-attr="placeholder:quiz.varName;aria-label:quiz.varName">
  <select class="v-mode" data-i18n-attr="aria-label:quiz.varMode">
    <option value="range" data-i18n="quiz.varRange"></option>
    <option value="list" data-i18n="quiz.varList"></option>
  </select>
  <span class="v-range">
    <input type="text" inputmode="decimal" class="v-min" data-i18n-attr="placeholder:quiz.varMin;aria-label:quiz.varMin">
    <input type="text" inputmode="decimal" class="v-max" data-i18n-attr="placeholder:quiz.varMax;aria-label:quiz.varMax">
    <input type="text" inputmode="decimal" class="v-step" data-i18n-attr="placeholder:quiz.varStep;aria-label:quiz.varStep">
  </span>
  <input type="text" class="v-list" hidden data-i18n-attr="placeholder:quiz.varListPh;aria-label:quiz.varList">
  <button type="button" class="btn-quiet small v-del" data-i18n-attr="title:quiz.remove;aria-label:quiz.remove">×</button>`;

let radioGroup = 0;

export function mountQuizEditor(root) {
  root.innerHTML = `<label class="check q-shuffle-l"><input type="checkbox" class="q-shuffle"> <span data-i18n="quiz.shuffle"></span></label>
    <label class="check q-grade-l"><input type="checkbox" class="q-grade">
      <span><span data-i18n="quiz.showGrade"></span> <span class="hint" data-i18n="quiz.showGradeHint"></span></span></label>
    <div class="q-list"></div>
    <p><button type="button" class="btn-quiet q-add" data-i18n="quiz.add"></button></p>`;
  applyI18n(root);
  const list = root.querySelector('.q-list');
  const cards = () => [...list.querySelectorAll('.q-card')];
  let sample = 0; // cambia el alumno de ejemplo con «Otro ejemplo»

  const tpl = (html, cls, tag = 'div') => { const el = document.createElement(tag); el.className = cls; el.innerHTML = html; applyI18n(el); return el; };

  function addVar(card, v = {}) {
    const row = tpl(VAR_HTML, 'v-row');
    row.querySelector('.v-name').value = v.name ?? '';
    const isList = Array.isArray(v.list);
    row.querySelector('.v-mode').value = isList ? 'list' : 'range';
    if (isList) row.querySelector('.v-list').value = v.list.map(fmtNum).join('; ');
    else for (const k of ['min', 'max', 'step']) row.querySelector(`.v-${k}`).value = v[k] != null ? fmtNum(v[k]) : '';
    syncVarMode(row);
    card.querySelector('.q-vars').append(row);
    return row;
  }
  const syncVarMode = (row) => {
    const isList = row.querySelector('.v-mode').value === 'list';
    row.querySelector('.v-range').hidden = isList;
    row.querySelector('.v-list').hidden = !isList;
  };

  function addOption(card, text = '', correct = false) {
    const row = tpl(`<input type="radio" class="o-correct" data-i18n-attr="title:quiz.correct;aria-label:quiz.correct">
      <input type="text" class="o-text" maxlength="500">
      <button type="button" class="btn-quiet small o-del" data-i18n-attr="title:quiz.remove;aria-label:quiz.remove">×</button>`, 'o-row');
    row.querySelector('.o-correct').name = card.dataset.group;
    row.querySelector('.o-correct').checked = correct;
    row.querySelector('.o-text').value = text;
    card.querySelector('.q-opts').append(row);
    return row;
  }

  function addQuestion(q = { type: 'num', text: '', points: 1 }, k = {}) {
    const card = tpl(CARD_HTML, 'q-card stack');
    card.dataset.group = `q-correct-${++radioGroup}`;
    card.querySelector('.q-type').value = q.type;
    card.querySelector('.q-text').value = q.type === 'gap' ? joinGaps(q.text ?? '', k.gaps) : q.text ?? '';
    card.querySelector('.q-points').value = fmtNum(q.points ?? 1);
    if (q.type === 'mc') {
      (q.options?.length ? q.options : ['', '']).forEach((o, i) => addOption(card, o, k.correct === i));
    } else {
      (q.vars || []).forEach((v) => addVar(card, v));
      card.querySelector('.q-formula').value = k.formula ?? '';
      card.querySelector('.q-unit').value = q.unit ?? '';
      card.querySelector('.q-tol').value = fmtNum(k.tol ?? 1);
    }
    list.append(card);
    syncType(card);
    return card;
  }
  function syncType(card) {
    const type = card.querySelector('.q-type').value;
    const mc = type === 'mc', gap = type === 'gap';
    card.querySelector('.q-num').hidden = mc;
    card.querySelector('.q-mc').hidden = !mc;
    // En huecos, las soluciones van en el propio texto: sin fórmula ni unidad aparte.
    card.querySelector('.q-formula-l').hidden = gap;
    card.querySelector('.q-unit-l').hidden = gap;
    // Debajo del enunciado, un ejemplo del tipo elegido y cómo se escribe.
    card.querySelectorAll('.q-help').forEach((h) => { h.hidden = h.dataset.type !== type; });
    card.querySelector('.q-answer').classList.toggle('only-tol', gap);
    if (mc && !card.querySelector('.o-row')) { addOption(card); addOption(card); }
  }

  /** Lee una tarjeta: { q, k } tal como se guardan (sin comprobar). */
  function readCard(card) {
    const type = card.querySelector('.q-type').value;
    const q = { type, text: card.querySelector('.q-text').value.trim(), points: parseAnswer(card.querySelector('.q-points').value) ?? NaN };
    if (type === 'mc') {
      const rows = [...card.querySelectorAll('.o-row')];
      q.options = rows.map((r) => r.querySelector('.o-text').value.trim());
      const correct = rows.findIndex((r) => r.querySelector('.o-correct').checked);
      return { q, k: { correct: correct >= 0 ? correct : null } };
    }
    q.vars = [...card.querySelectorAll('.v-row')].map((r) => {
      const name = r.querySelector('.v-name').value.trim();
      if (r.querySelector('.v-mode').value === 'list') {
        return { name, list: r.querySelector('.v-list').value.split(';').map((x) => parseAnswer(x)).filter((n) => n != null) };
      }
      const num = (c) => parseAnswer(r.querySelector(`.v-${c}`).value) ?? NaN;
      return { name, min: num('min'), max: num('max'), step: num('step') };
    });
    const tol = parseAnswer(card.querySelector('.q-tol').value) ?? NaN;
    if (type === 'gap') {
      const { text, gaps } = splitGaps(q.text);
      return { q: { ...q, text }, k: { tol, gaps } };
    }
    const unit = card.querySelector('.q-unit').value.trim();
    if (unit) q.unit = unit;
    return { q, k: { formula: card.querySelector('.q-formula').value.trim(), tol } };
  }

  /** Comprueba la tarjeta y enseña un ejemplo (o el error). */
  function renderCheck(card, i) {
    card.querySelector('.q-title').textContent = t('quiz.title', { n: i + 1 });
    const box = card.querySelector('.q-check');
    const { q, k } = readCard(card);
    const err = checkQuestion(q, k);
    box.classList.toggle('error', !!err);
    if (err) { box.textContent = t(`quiz.err.${err.code}`, { near: err.near ?? '' }); return; }
    const who = `ejemplo-${sample}`;
    const { values, order } = variantOf(q, 'muestra', who, i);
    if (q.type === 'mc') {
      box.innerHTML = `${esc(t('quiz.exampleMc', { answer: q.options[k.correct] }))}
        <span class="muted">${esc(t('quiz.exampleOrder', { list: order.map((o) => q.options[o]).join(' · ') }))}</span>`;
      return;
    }
    if (q.type === 'gap') {
      const exp = expectedFor(q, k, 'muestra', who, i);
      if (exp.some((e) => typeof e === 'number' && !Number.isFinite(e))) { box.classList.add('error'); box.textContent = t('quiz.err.nan'); return; }
      // Lo que ve el alumno: cada hueco en blanco, con su número. Las soluciones, aparte.
      const shown = fillText(q.text, values, fmtNum).replace(/\[\[(\d+)\]\]/g, (m, j) => `____ (${Number(j) + 1})`);
      const sols = (k.gaps || []).map((g, j) => `${j + 1}) ${g.formula != null
        ? `${fmtNum(roundSig(exp[j], 6))} (±${fmtNum(k.tol)} %)`
        : (g.answers || []).join(' / ')}`).join(' · ');
      box.innerHTML = `<div>${esc(t('quiz.exampleGaps'))} <em>${esc(shown)}</em></div>
        <div>${esc(t('quiz.gapSolutions', { list: sols }))}</div>
        <button type="button" class="btn-quiet small q-resample" data-i18n="quiz.otherExample"></button>`;
      applyI18n(box);
      return;
    }
    const sol = roundSig(expectedFor(q, k, 'muestra', who, i), 6);
    box.innerHTML = `<div>${esc(t('quiz.exampleText'))} <em>${esc(fillText(q.text, values, fmtNum))}</em></div>
      <div>${esc(t('quiz.exampleAnswer', { answer: `${fmtNum(sol)}${q.unit ? ` ${q.unit}` : ''}`, tol: fmtNum(k.tol) }))}
      <button type="button" class="btn-quiet small q-resample" data-i18n="quiz.otherExample"></button></div>`;
    applyI18n(box);
    if (!Number.isFinite(sol)) { box.classList.add('error'); box.textContent = t('quiz.err.nan'); }
  }
  const renderAll = () => {
    cards().forEach(renderCheck);
    root.querySelector('.q-add').disabled = cards().length >= MAX_QUESTIONS;
  };

  // Delegación de eventos: todas las tarjetas comparten los mismos manejadores.
  list.addEventListener('input', (e) => { const c = e.target.closest('.q-card'); if (c) renderCheck(c, cards().indexOf(c)); });
  list.addEventListener('change', (e) => {
    const card = e.target.closest('.q-card');
    if (e.target.matches('.q-type')) syncType(card);
    if (e.target.matches('.v-mode')) syncVarMode(e.target.closest('.v-row'));
    if (card) renderCheck(card, cards().indexOf(card));
  });
  list.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    const card = b?.closest('.q-card');
    if (!b || !card) return;
    if (b.matches('.q-del')) card.remove();
    else if (b.matches('.q-up') && card.previousElementSibling) card.previousElementSibling.before(card);
    else if (b.matches('.q-down') && card.nextElementSibling) card.nextElementSibling.after(card);
    else if (b.matches('.q-add-var')) { if (card.querySelectorAll('.v-row').length < MAX_VARS) addVar(card).querySelector('.v-name').focus(); }
    else if (b.matches('.v-del')) b.closest('.v-row').remove();
    else if (b.matches('.q-add-opt')) { if (card.querySelectorAll('.o-row').length < MAX_OPTIONS) addOption(card).querySelector('.o-text').focus(); }
    else if (b.matches('.o-del')) b.closest('.o-row').remove();
    else if (b.matches('.q-resample')) sample++;
    else return;
    renderAll();
  });
  root.querySelector('.q-add').addEventListener('click', () => {
    addQuestion().querySelector('.q-text').focus();
    renderAll();
  });
  document.addEventListener('langchange', () => { applyI18n(root); renderAll(); });

  return {
    /** Sustituye las tarjetas por estas preguntas (con su clave). */
    setQuiz({ questions = [], key = [], shuffle = false, showGrade = false } = {}) {
      root.querySelector('.q-shuffle').checked = !!shuffle;
      root.querySelector('.q-grade').checked = !!showGrade;
      list.innerHTML = '';
      questions.forEach((q, i) => addQuestion(q, key[i] || {}));
      renderAll();
    },
    /** { questions, key } listos para guardar, o { error } con el mensaje ya traducido. */
    read() {
      const questions = [], key = [];
      for (const [i, card] of cards().entries()) {
        const { q, k } = readCard(card);
        const err = checkQuestion(q, k);
        if (err) {
          card.scrollIntoView({ block: 'center' });
          return { error: t('quiz.errAt', { n: i + 1, msg: t(`quiz.err.${err.code}`, { near: err.near ?? '' }) }) };
        }
        if (q.type === 'mc') {
          // Se quitan las opciones vacías y se recoloca el índice de la correcta.
          const keep = q.options.map((o, j) => [o, j]).filter(([o]) => o);
          key.push({ correct: keep.findIndex(([, j]) => j === k.correct) });
          questions.push({ ...q, options: keep.map(([o]) => o) });
        } else {
          key.push(k);
          questions.push(q.vars?.length ? q : { ...q, vars: undefined });
        }
      }
      return { questions, key, shuffle: root.querySelector('.q-shuffle').checked, showGrade: root.querySelector('.q-grade').checked };
    },
    get count() { return cards().length; },
  };
}
