// Editor de preguntas del examen: numéricas (enunciado con variables, fórmula, tolerancia) y de opción
// múltiple. Lo usa «Cuestionario» del panel mientras el examen está en espera.
// Cada tarjeta se comprueba al escribir y enseña un ejemplo: los datos de un alumno cualquiera y su solución.
import { esc, fmtNum } from '../common.js';
import { t, applyI18n } from '../i18n/index.js';
import {
  MAX_QUESTIONS, MAX_OPTIONS, MAX_VARS, variantOf, fillText, parseAnswer, checkQuestion, expectedFor, roundSig,
  splitGaps, joinGaps, quizToFile, quizFromFile, mergeQuizzes, questionKey,
} from '../quiz.js';


const CARD_HTML = `
  <div class="q-head">
    <label class="q-sel-l" data-i18n-attr="title:quiz.selectHint"><input type="checkbox" class="q-sel" data-i18n-attr="aria-label:quiz.selectHint"></label>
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

/** fileName(): nombre del fichero al exportar (sin extensión). */
export function mountQuizEditor(root, { fileName = () => 'cuestionario' } = {}) {
  root.innerHTML = `<div class="q-io">
      <div class="row">
        <button type="button" class="btn-quiet small q-import" data-i18n="quiz.import"></button>
        <button type="button" class="btn-quiet small q-export"></button>
        <button type="button" class="btn-quiet small q-append"></button>
        <input type="file" class="q-file" accept=".json,application/json" hidden>
      </div>
      <p class="hint" data-i18n="quiz.ioHint"></p>
      <p class="small q-io-msg" role="status" hidden></p>
      <div class="q-pick" hidden></div>
    </div>
    <label class="check q-shuffle-l"><input type="checkbox" class="q-shuffle"> <span data-i18n="quiz.shuffle"></span></label>
    <label class="check q-grade-l"><input type="checkbox" class="q-grade">
      <span><span data-i18n="quiz.showGrade"></span> <span class="hint" data-i18n="quiz.showGradeHint"></span></span></label>
    <label class="check q-sol-l"><input type="checkbox" class="q-sol">
      <span><span data-i18n="quiz.showSolutions"></span> <span class="hint" data-i18n="quiz.showSolutionsHint"></span></span></label>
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
    renderIo();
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

  // ---------- Exportar, ampliar un fichero e importar (ver quizToFile / quizFromFile / mergeQuizzes en quiz.js) ----------
  // Una página no puede modificar un fichero del disco (Safari y Firefox, no): «Añadir a un fichero» lo lee, le añade
  // las preguntas y descarga el resultado con el mismo nombre, para que el profesor sustituya el antiguo.
  const ioMsg = root.querySelector('.q-io-msg');
  const say = (text, error = false) => { ioMsg.textContent = text; ioMsg.classList.toggle('error', error); ioMsg.hidden = false; };
  const selected = () => cards().filter((c) => c.querySelector('.q-sel').checked);
  /** Las marcadas o, si no hay ninguna, todas. */
  const chosen = () => (selected().length ? selected() : cards());
  function renderIo() {
    const n = selected().length;
    root.querySelector('.q-export').textContent = n ? t('quiz.exportSel', { count: n }) : t('quiz.exportAll');
    root.querySelector('.q-append').textContent = n ? t('quiz.appendSel', { count: n }) : t('quiz.appendAll');
  }
  root.addEventListener('change', (e) => { if (e.target.matches('.q-sel')) renderIo(); });

  function download(name, quiz) {
    // El enlace va dentro del editor: con un <dialog> modal abierto, Safari no descarga desde fuera de él (el resto de
    // la página es inerte). Y la URL se libera tarde: Safari puede empezar la descarga después de unos segundos.
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(quizToFile(quiz), null, 2)], { type: 'application/json' }));
    a.download = name;
    a.hidden = true;
    root.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  }
  /** Lee las tarjetas elegidas, o dice qué falla. Solo se exporta lo que se podría guardar. */
  function readChosen() {
    if (!cards().length) { say(t('quiz.exportEmpty'), true); return null; }
    const r = readCards(chosen());
    if (r.error) { say(r.error, true); return null; }
    return r;
  }

  root.querySelector('.q-export').addEventListener('click', () => {
    const r = readChosen();
    if (!r) return;
    const name = `${fileName()}.json`;
    download(name, r);
    say(t('quiz.exportDone', { name }));
  });

  const fileInput = root.querySelector('.q-file');
  let pendingAppend = null; // preguntas que se van a añadir al fichero que elija
  root.querySelector('.q-append').addEventListener('click', () => {
    pendingAppend = readChosen();
    if (pendingAppend) fileInput.click();
  });
  root.querySelector('.q-import').addEventListener('click', () => { pendingAppend = null; fileInput.click(); });
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files[0];
    fileInput.value = ''; // para poder elegir otra vez el mismo fichero
    const toAppend = pendingAppend;
    pendingAppend = null;
    if (!f) return;
    let file;
    try { file = quizFromFile(JSON.parse(await f.text())); } catch { return say(t('quiz.importBad'), true); }
    if (toAppend) {
      const m = mergeQuizzes(file, toAppend);
      if (!m.added) return say(t('quiz.appendNothing', { name: f.name }));
      download(f.name, m);
      say([t('quiz.appendDone', { name: f.name, count: m.added, total: m.questions.length }),
        m.skipped ? t('quiz.appendSkipped', { count: m.skipped }) : ''].filter(Boolean).join(' '));
    } else {
      showPicker(file, f.name);
    }
  });

  // Importar: primero la lista de preguntas del fichero, para elegir cuáles añadir.
  const pick = root.querySelector('.q-pick');
  let picking = null;
  const short = (s) => (s.length > 110 ? `${s.slice(0, 110)}…` : s);
  function showPicker(file, name) {
    picking = file;
    ioMsg.hidden = true;
    const typeKey = { num: 'quiz.typeNum', mc: 'quiz.typeMc', gap: 'quiz.typeGap' };
    // Las que ya están en el editor (mismo tipo y enunciado) salen marcadas como repetidas y sin seleccionar.
    const here = new Map();
    cards().forEach((c, j) => { const k = questionKey(readCard(c).q); if (!here.has(k)) here.set(k, j + 1); });
    const dup = file.questions.map((q) => here.get(questionKey(q)));
    const nDup = dup.filter(Boolean).length;
    pick.innerHTML = `<p class="small strong">${esc(t('quiz.pickTitle', { name, count: file.questions.length }))}</p>
      ${nDup ? `<p class="small">${esc(t('quiz.pickDupHint', { count: nDup }))}</p>` : ''}
      <div class="q-pick-list">${file.questions.map((q, i) => `
        <label class="check"><input type="checkbox" class="q-pick-cb" data-i="${i}" ${dup[i] ? 'data-dup="1"' : 'checked'}>
          <span><span class="muted">${i + 1}. ${esc(t(typeKey[q.type]))} ·</span> ${esc(short(q.type === 'gap' ? joinGaps(q.text, file.key[i].gaps) : q.text) || '—')}
          ${dup[i] ? `<span class="q-pick-dup">${esc(t('quiz.pickDup', { n: dup[i] }))}</span>` : ''}</span></label>`).join('')}
      </div>
      <p class="small q-pick-ask" hidden></p>
      <div class="row">
        <button type="button" class="btn-primary small q-pick-add"></button>
        <button type="button" class="btn-quiet small q-pick-all">${esc(t('quiz.pickAll'))}</button>
        <button type="button" class="btn-quiet small q-pick-none">${esc(t('quiz.pickNone'))}</button>
        <button type="button" class="btn-quiet small q-pick-cancel">${esc(t('quiz.pickCancel'))}</button>
      </div>`;
    pick.hidden = false;
    renderPick();
  }
  const pickBoxes = () => [...pick.querySelectorAll('.q-pick-cb')];
  let askedDup = false; // ya se ha preguntado por las repetidas marcadas
  function renderPick() {
    const n = pickBoxes().filter((b) => b.checked).length;
    const add = pick.querySelector('.q-pick-add');
    add.textContent = t('quiz.pickAdd', { count: n });
    add.disabled = n === 0;
    askedDup = false;
    pick.querySelector('.q-pick-ask').hidden = true;
  }
  const closePicker = () => { pick.hidden = true; pick.innerHTML = ''; picking = null; };
  pick.addEventListener('change', renderPick);
  pick.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.matches('.q-pick-all, .q-pick-none')) { pickBoxes().forEach((x) => { x.checked = b.matches('.q-pick-all'); }); renderPick(); }
    else if (b.matches('.q-pick-cancel')) closePicker();
    else if (b.matches('.q-pick-add')) {
      const boxes = pickBoxes().filter((x) => x.checked);
      const nDup = boxes.filter((x) => x.dataset.dup).length;
      if (nDup && !askedDup) {
        // Antes de añadir otra vez una pregunta que ya está, se pregunta (pulsar de nuevo confirma).
        const ask = pick.querySelector('.q-pick-ask');
        ask.textContent = t('quiz.pickDupAsk', { count: nDup });
        ask.hidden = false;
        b.textContent = t('quiz.pickDupConfirm', { count: boxes.length });
        askedDup = true;
        return;
      }
      const idx = boxes.map((x) => Number(x.dataset.i));
      if (cards().length + idx.length > MAX_QUESTIONS) return say(t('quiz.importTooMany', { max: MAX_QUESTIONS }), true);
      // Se añaden al final; el editor las comprueba como si se hubieran escrito a mano.
      idx.forEach((i) => addQuestion(picking.questions[i], picking.key[i]));
      closePicker();
      renderAll();
      say(t('quiz.importDone', { count: idx.length }));
    }
  });

  /** { questions, key } de estas tarjetas, o { error } con el mensaje ya traducido. */
  function readCards(list) {
    const questions = [], key = [];
    for (const card of list) {
      const { q, k } = readCard(card);
      const err = checkQuestion(q, k);
      if (err) {
        card.scrollIntoView({ block: 'center' });
        return { error: t('quiz.errAt', { n: cards().indexOf(card) + 1, msg: t(`quiz.err.${err.code}`, { near: err.near ?? '' }) }) };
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
    return { questions, key };
  }

  const api = {
    /** Sustituye las tarjetas por estas preguntas (con su clave). */
    setQuiz({ questions = [], key = [], shuffle = false, showGrade = false, showSolutions = false } = {}) {
      root.querySelector('.q-shuffle').checked = !!shuffle;
      root.querySelector('.q-grade').checked = !!showGrade;
      root.querySelector('.q-sol').checked = !!showSolutions;
      root.querySelector('.q-io-msg').hidden = true;
      closePicker();
      list.innerHTML = '';
      questions.forEach((q, i) => addQuestion(q, key[i] || {}));
      renderAll();
    },
    /** { questions, key } listos para guardar, o { error } con el mensaje ya traducido. */
    read() {
      const r = readCards(cards());
      if (r.error) return r;
      return { ...r, shuffle: root.querySelector('.q-shuffle').checked, showGrade: root.querySelector('.q-grade').checked,
        showSolutions: root.querySelector('.q-sol').checked };
    },
    get count() { return cards().length; },
  };
  return api;
}
