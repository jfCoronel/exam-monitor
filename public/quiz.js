// Preguntas del examen: lógica sin DOM ni Firebase. La usan el alumno (ver sus datos), el panel
// (corregir), el editor del profesor (probar) y los tests.
//
// Una pregunta (lo que leen los alumnos, /exams/{id}/questions/{i}):
//   { type: 'num', text, points, unit?, vars?: [{ name, min, max, step } | { name, list: [n, …] }] }
//   { type: 'mc',  text, points, options: [texto, …] }
//   { type: 'gap', text, points, vars? }      text con huecos [[0]], [[1]]…
// Su clave (solo el profesor, /exams/{id}/key/{i}):
//   num: { formula, tol }  (tol en %)        mc: { correct }  (índice de la opción correcta)
//   gap: { tol, gaps: [{ answers: [texto, …] } | { formula }] }
// Respuestas del alumno: un número (num, mc) o, en huecos, { índice del hueco: texto }.
//
// Los datos de cada alumno no se guardan: salen de un generador pseudoaleatorio con semilla
// examen + alumno + pregunta, así que el alumno y el panel obtienen siempre los mismos y el alumno
// no puede elegirlos. Cambiar una pregunta no cambia los datos de las demás.

export const MAX_QUESTIONS = 30;
export const MAX_OPTIONS = 8;
export const MAX_VARS = 8;
export const MAX_GAPS = 10;
export const VAR_RE = /^[A-Za-z_][A-Za-z0-9_]{0,15}$/;

// RTDB devuelve las listas como arrays o como objetos { "0": …, "1": … }: se dejan siempre como arrays.
const arr = (v) => (v == null ? [] : Array.isArray(v) ? v.filter((x) => x != null)
  : Object.keys(v).sort((a, b) => a - b).map((k) => v[k]));

/** Preguntas tal como llegan de la base de datos → arrays limpios. */
export const normQuestions = (raw) => arr(raw).map((q) => ({
  ...q,
  vars: q.vars ? arr(q.vars).map((v) => (v.list ? { ...v, list: arr(v.list) } : v)) : undefined,
  options: q.options ? arr(q.options) : undefined,
}));
/** Clave → array con el mismo índice que las preguntas. */
export const normKey = (raw) => arr(raw).map((k) => (k?.gaps
  ? { ...k, gaps: arr(k.gaps).map((g) => (g.answers ? { ...g, answers: arr(g.answers) } : g)) } : k));
/** Respuestas de un alumno → { índice: número }. */
export const normAnswers = (raw) => (raw ? Object.fromEntries(Object.entries(raw).filter(([, v]) => v != null)
  .map(([q, v]) => [q, typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x != null)) : v])) : {});

// ---------- Generador pseudoaleatorio ----------
function hash32(str) { // FNV-1a
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
/** Números en [0, 1) siempre iguales para la misma semilla (mulberry32). */
export function seededRandom(seed) {
  let a = hash32(String(seed));
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const decimals = (n) => { const s = String(n); const i = s.indexOf('.'); return i < 0 ? 0 : s.length - i - 1; };

/** Valores posibles de una variable (para comprobar la definición y para elegir uno). */
export function varChoices(v) {
  if (Array.isArray(v.list)) return v.list.filter((n) => Number.isFinite(n));
  const { min, max, step } = v;
  if (![min, max, step].every(Number.isFinite) || step <= 0 || max < min) return [];
  const n = Math.floor((max - min) / step + 1e-9) + 1;
  if (n > 100000) return [];
  const d = Math.max(decimals(min), decimals(step));
  return Array.from({ length: n }, (_, k) => Number((min + k * step).toFixed(d)));
}

/**
 * Lo que le toca a un alumno en una pregunta: los valores de sus variables y, en opción múltiple,
 * el orden en que ve las opciones (índices de las opciones originales).
 */
export function variantOf(q, examId, uid, qi) {
  const rand = seededRandom(`${examId}:${uid}:${qi}`);
  const values = {};
  for (const v of q.vars || []) {
    const c = varChoices(v);
    values[v.name] = c.length ? c[Math.floor(rand() * c.length)] : NaN;
  }
  let order = null;
  if (q.type === 'mc') {
    order = (q.options || []).map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  }
  return { values, order };
}

/** Orden en que un alumno ve las preguntas (índices originales). Sin mezclar, el del profesor. */
export function questionOrder(n, examId, uid, shuffle) {
  const order = Array.from({ length: n }, (_, i) => i);
  if (!shuffle) return order;
  const rand = seededRandom(`${examId}:${uid}:orden`);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  return order;
}

// ---------- Fórmulas ----------
// Números con punto decimal, variables, + − * / ^, paréntesis y funciones; los argumentos, separados por comas.
// No se usa eval(): la fórmula la escribe el profesor, pero se evalúa también en otros navegadores.
const FUNCS = {
  sqrt: Math.sqrt, exp: Math.exp, ln: Math.log, log: Math.log10, log10: Math.log10, abs: Math.abs,
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
  min: Math.min, max: Math.max, pow: Math.pow, round: Math.round, floor: Math.floor, ceil: Math.ceil,
};
const CONSTS = { pi: Math.PI, e: Math.E };
export const RESERVED = new Set([...Object.keys(FUNCS), ...Object.keys(CONSTS)]);

/** Error de fórmula con un código para traducir (quiz.err.<code>) y el trozo que falla. */
export class FormulaError extends Error {
  constructor(code, near = '') { super(code); this.code = code; this.near = near; }
}

function tokenize(src) {
  const out = [];
  const re = /\s*(?:(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|([A-Za-z_][A-Za-z0-9_]*)|(\*\*|[-+*/^(),]))/y;
  let i = 0;
  const s = String(src);
  while (i < s.length) {
    if (/^\s*$/.test(s.slice(i))) break;
    re.lastIndex = i;
    const m = re.exec(s);
    if (!m) throw new FormulaError('char', s.slice(i).trim()[0]);
    if (m[1] !== undefined) out.push({ t: 'num', v: Number(m[1]) });
    else if (m[2] !== undefined) out.push({ t: 'id', v: m[2] });
    else out.push({ t: 'op', v: m[3] === '**' ? '^' : m[3] });
    i = re.lastIndex;
  }
  return out;
}

/** Compila una fórmula a una función (valores) → número. Lanza FormulaError si está mal escrita. */
export function compileFormula(src, varNames = []) {
  const toks = tokenize(src);
  const known = new Set(varNames);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v) => peek()?.t === 'op' && peek().v === v;
  const take = (v) => { if (!isOp(v)) throw new FormulaError(v === ')' ? 'paren' : 'syntax', peek()?.v ?? ''); p++; };

  function expr() {
    let left = term();
    while (isOp('+') || isOp('-')) {
      const op = toks[p++].v, a = left, b = term();
      left = op === '+' ? (env) => a(env) + b(env) : (env) => a(env) - b(env);
    }
    return left;
  }
  function term() {
    let left = unary();
    while (isOp('*') || isOp('/')) {
      const op = toks[p++].v, a = left, b = unary();
      left = op === '*' ? (env) => a(env) * b(env) : (env) => a(env) / b(env);
    }
    return left;
  }
  function unary() {
    if (isOp('-')) { p++; const a = unary(); return (env) => -a(env); }
    if (isOp('+')) { p++; return unary(); }
    return power();
  }
  function power() {
    const base = primary();
    if (isOp('^')) { p++; const ex = unary(); return (env) => base(env) ** ex(env); } // asociativa por la derecha
    return base;
  }
  function primary() {
    const tk = peek();
    if (!tk) throw new FormulaError('end');
    if (tk.t === 'num') { p++; return () => tk.v; }
    if (isOp('(')) { p++; const e = expr(); take(')'); return e; }
    if (tk.t === 'id') {
      p++;
      if (isOp('(')) {
        const f = FUNCS[tk.v];
        if (!f) throw new FormulaError('func', tk.v);
        p++;
        const args = [];
        if (!isOp(')')) { args.push(expr()); while (isOp(',')) { p++; args.push(expr()); } }
        take(')');
        return (env) => f(...args.map((a) => a(env)));
      }
      if (known.has(tk.v)) return (env) => env[tk.v];
      if (tk.v in CONSTS) return () => CONSTS[tk.v];
      throw new FormulaError('var', tk.v);
    }
    throw new FormulaError('syntax', tk.v);
  }

  if (!toks.length) throw new FormulaError('empty');
  const fn = expr();
  if (p < toks.length) throw new FormulaError('syntax', toks[p].v);
  return fn;
}

/** Valor de la fórmula con esos valores (NaN si no se puede calcular). */
export function evalFormula(src, values) {
  try { return compileFormula(src, Object.keys(values))(values); } catch { return NaN; }
}

// ---------- Textos y respuestas ----------
/** Enunciado con los valores del alumno: {P} → 150. fmt da formato a cada número. */
export const fillText = (text, values, fmt = String) =>
  String(text).replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, k) => (k in values ? fmt(values[k]) : m));

/**
 * Número escrito por el alumno: admite coma o punto decimal, espacios y notación científica
 * (1,2e3; 1.2E-3; 1,2·10^3; 1,2x10^3). Devuelve null si no es un número.
 */
export function parseAnswer(raw) {
  let s = String(raw ?? '').trim().replace(/\s+/g, '').replace(/−/g, '-');
  if (!s) return null;
  s = s.replace(/[·x×*]10\^([+-]?\d+)$/i, 'e$1');
  if (/^[+-]?\d{1,3}(\.\d{3})+,\d+$/.test(s)) s = s.replace(/\./g, ''); // 1.234,5
  s = s.replace(',', '.');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// ---------- Huecos ----------
const GAP_RE = /\[\[(.*?)\]\]/g;

/**
 * Texto del profesor con las respuestas entre dobles corchetes → lo que ve el alumno y la clave.
 * [[kJ/kg; kJ·kg^-1]] acepta cualquiera de las dos (separadas por punto y coma: la coma es decimal); [[= P*V/R]] se calcula con los datos del alumno.
 */
export function splitGaps(raw) {
  const gaps = [];
  const text = String(raw).replace(GAP_RE, (m, inside) => {
    const s = inside.trim();
    gaps.push(s.startsWith('=') ? { formula: s.slice(1).trim() } : { answers: s.split(';').map((a) => a.trim()).filter(Boolean) });
    return `[[${gaps.length - 1}]]`;
  });
  return { text, gaps };
}
/** Lo contrario, para volver a editar: [[0]] → [[respuestas]]. */
export const joinGaps = (text, gaps = []) => String(text).replace(/\[\[(\d+)\]\]/g, (m, i) => {
  const g = gaps[i];
  return !g ? m : g.formula != null ? `[[= ${g.formula}]]` : `[[${(g.answers || []).join('; ')}]]`;
});
// ---------- Exportar e importar (fichero JSON) ----------
// Formato pensado para leerlo y retocarlo a mano: cada pregunta lleva su solución al lado y los huecos van
// escritos como en el editor ([[agua; H2O]], [[= P*V/R]]). No lleva datos del examen ni de los alumnos.
export const QUIZ_FILE_FORMAT = 'exam-monitor-quiz';

/** { questions, key } (como se guardan) → objeto para el fichero. */
export function quizToFile({ questions = [], key = [] }) {
  return {
    format: QUIZ_FILE_FORMAT,
    version: 1,
    questions: questions.map((q, i) => {
      const k = key[i] || {};
      const base = { type: q.type, text: q.text, points: q.points };
      if (q.type === 'mc') return { ...base, options: q.options || [], correct: k.correct ?? null };
      const vars = q.vars?.length ? { vars: q.vars } : {};
      if (q.type === 'gap') return { ...base, text: joinGaps(q.text, k.gaps), ...vars, tol: k.tol ?? 1 };
      return { ...base, ...(q.unit ? { unit: q.unit } : {}), ...vars, formula: k.formula ?? '', tol: k.tol ?? 1 };
    }),
  };
}

/**
 * Objeto leído del fichero → { questions, key } con la forma del editor. Solo comprueba la forma: el contenido
 * (fórmulas, variables, puntos…) lo comprueba el editor pregunta a pregunta, como si se hubieran escrito a mano.
 * Lanza Error('bad_file') si no es un cuestionario de Exam Monitor.
 */
export function quizFromFile(obj) {
  if (!obj || obj.format !== QUIZ_FILE_FORMAT || !Array.isArray(obj.questions)) throw new Error('bad_file');
  const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const str = (v) => (typeof v === 'string' ? v : '');
  const vars = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object').map((x) => (Array.isArray(x.list)
    ? { name: str(x.name), list: x.list.filter((n) => typeof n === 'number') }
    : { name: str(x.name), min: num(x.min), max: num(x.max), step: num(x.step) })) : []);
  const questions = [], key = [];
  for (const it of obj.questions) {
    if (!it || !['num', 'mc', 'gap'].includes(it.type)) throw new Error('bad_file');
    const base = { type: it.type, text: str(it.text), points: num(it.points, 1) };
    if (it.type === 'mc') {
      questions.push({ ...base, options: Array.isArray(it.options) ? it.options.map(str) : [] });
      key.push({ correct: Number.isInteger(it.correct) ? it.correct : null });
    } else if (it.type === 'gap') {
      const { text, gaps } = splitGaps(base.text);
      questions.push({ ...base, text, vars: vars(it.vars) });
      key.push({ tol: num(it.tol, 1), gaps });
    } else {
      questions.push({ ...base, unit: str(it.unit), vars: vars(it.vars) });
      key.push({ formula: str(it.formula), tol: num(it.tol, 1) });
    }
  }
  return { questions, key };
}

/**
 * Añade a un cuestionario (el de un fichero) las preguntas de otro, sin repetir las que ya tiene: misma pregunta y
 * misma solución, tal como se escriben en el fichero. Devuelve { questions, key, added, skipped }.
 */
/**
 * Clave para reconocer la misma pregunta al importar: tipo y enunciado, sin distinguir mayúsculas ni espacios
 * (en los huecos, sin las soluciones). Otra puntuación o tolerancia sigue siendo la misma pregunta.
 */
export const questionKey = (q) => `${q.type}:${String(q.text ?? '').toLowerCase().replace(/\s+/g, ' ').trim()}`;

export function mergeQuizzes(base, extra) {
  const sig = (q, k) => JSON.stringify(quizToFile({ questions: [q], key: [k] }).questions[0]);
  const seen = new Set(base.questions.map((q, i) => sig(q, base.key[i])));
  const questions = [...base.questions], key = [...base.key];
  let added = 0, skipped = 0;
  extra.questions.forEach((q, i) => {
    const s = sig(q, extra.key[i]);
    if (seen.has(s)) { skipped++; return; }
    seen.add(s);
    questions.push(q); key.push(extra.key[i]);
    added++;
  });
  return { questions, key, added, skipped };
}

/** Trozos del enunciado de huecos: texto y huecos, en orden ({ text } o { gap: índice }). */
export function gapParts(text) {
  const parts = [];
  let last = 0;
  for (const m of String(text).matchAll(/\[\[(\d+)\]\]/g)) {
    if (m.index > last) parts.push({ text: text.slice(last, m.index) });
    parts.push({ gap: Number(m[1]) });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

/** Texto comparable: sin mayúsculas, sin tildes y con los espacios normalizados. */
export const normText = (s) => String(s ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '')
  .toLowerCase().replace(/\s+/g, ' ').trim();

/** Solución de un hueco con los datos del alumno: número o lista de textos válidos. */
function gapExpected(g, values) {
  if (g.formula != null) return evalFormula(g.formula, values);
  const nums = (g.answers || []).map(parseAnswer);
  return nums.length && nums.every((n) => n != null) ? nums : g.answers || [];
}
function gapCorrect(g, values, raw, tol) {
  if (raw == null || String(raw).trim() === '') return false;
  const exp = gapExpected(g, values);
  if (typeof exp === 'number') return isClose(parseAnswer(raw), exp, tol);
  if (exp.length && typeof exp[0] === 'number') return exp.some((n) => isClose(parseAnswer(raw), n, tol));
  return exp.some((a) => normText(a) === normText(raw));
}

/** ¿Es correcta? Tolerancia relativa en %; si la solución es 0, la tolerancia se toma como absoluta. */
export function isClose(answer, expected, tolPct) {
  if (!Number.isFinite(answer) || !Number.isFinite(expected)) return false;
  const tol = (Math.abs(tolPct) || 0) / 100;
  return Math.abs(answer - expected) <= (expected === 0 ? tol : Math.abs(expected) * tol) + 1e-12;
}

/** Solución de una pregunta para un alumno: número (num) o índice de la opción correcta (mc). */
export function expectedFor(q, k, examId, uid, qi) {
  if (!k) return null;
  if (q.type === 'mc') return Number.isInteger(k.correct) ? k.correct : null;
  if (q.type === 'gap') {
    const { values } = variantOf(q, examId, uid, qi);
    return (k.gaps || []).map((g) => { const e = gapExpected(g, values); return typeof e === 'number' ? e : e[0]; });
  }
  return evalFormula(k.formula, variantOf(q, examId, uid, qi).values);
}

/**
 * Corrige las respuestas de un alumno. answers: { índice: número }. Devuelve una fila por pregunta
 * ({ answer, expected, correct, points }) y la puntuación total sobre la máxima.
 */
export function gradeStudent(questions, key, answers, examId, uid) {
  const items = questions.map((q, i) => {
    const k = key?.[i];
    const answer = answers?.[i] ?? null;
    const expected = expectedFor(q, k, examId, uid, i);
    if (q.type === 'gap') {
      // Cada hueco vale lo mismo: la pregunta puntúa en proporción a los huecos acertados.
      const gaps = k?.gaps || [];
      const { values } = variantOf(q, examId, uid, i);
      const ok = gaps.map((g, j) => gapCorrect(g, values, answer?.[j], k?.tol));
      const hits = ok.filter(Boolean).length;
      return { answer, expected, correct: gaps.length > 0 && hits === gaps.length, gapsOk: ok,
        points: gaps.length ? ((q.points || 0) * hits) / gaps.length : 0 };
    }
    const correct = answer == null ? false
      : q.type === 'mc' ? answer === expected : isClose(answer, expected, k?.tol);
    return { answer, expected, correct, points: correct ? (q.points || 0) : 0 };
  });
  const total = questions.reduce((a, q) => a + (q.points || 0), 0);
  return { items, score: items.reduce((a, x) => a + x.points, 0), total };
}

/** Número con hasta `sig` cifras significativas, sin ceros de más (para soluciones y datos). */
export function roundSig(n, sig = 4) {
  if (!Number.isFinite(n) || n === 0) return n;
  return Number(n.toPrecision(sig));
}

/**
 * Comprueba una pregunta con su clave (lo usa el editor antes de guardar).
 * Devuelve null si está bien o { code, near? } para quiz.err.<code>.
 */
export function checkQuestion(q, k) {
  if (!String(q.text || '').trim()) return { code: 'text' };
  if (!(q.points >= 0 && q.points <= 100)) return { code: 'points' };
  if (q.type === 'mc') {
    const opts = (q.options || []).filter((o) => String(o).trim());
    if (opts.length < 2) return { code: 'options' };
    if (!(Number.isInteger(k?.correct) && String(q.options[k.correct] ?? '').trim())) return { code: 'correct' };
    return null;
  }
  const names = new Set();
  if (q.type === 'gap' && !(k?.gaps?.length)) return { code: 'noGaps' };
  if (q.type === 'gap' && k.gaps.length > MAX_GAPS) return { code: 'tooManyGaps' };
  for (const v of q.vars || []) {
    if (!VAR_RE.test(v.name) || RESERVED.has(v.name)) return { code: 'varName', near: v.name };
    if (names.has(v.name)) return { code: 'varDup', near: v.name };
    names.add(v.name);
    if (!varChoices(v).length) return { code: 'varRange', near: v.name };
  }
  if (!(k?.tol >= 0 && k.tol <= 100)) return { code: 'tol' };
  if (q.type === 'gap') {
    for (const g of k.gaps) {
      if (g.formula != null) {
        try { compileFormula(g.formula, [...names]); } catch (err) { return { code: err.code, near: err.near }; }
      } else if (!g.answers?.length) return { code: 'emptyGap' };
    }
    return null;
  }
  try { compileFormula(k?.formula, [...names]); } catch (err) { return { code: err.code, near: err.near }; }
  return null;
}
