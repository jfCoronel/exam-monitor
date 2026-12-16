// Lógica de las preguntas (public/quiz.js): datos por alumno, fórmulas, respuestas y corrección.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  seededRandom, varChoices, variantOf, compileFormula, evalFormula, fillText, parseAnswer, isClose,
  gradeStudent, checkQuestion, roundSig,
} from '../public/quiz.js';

const Q_GAS = {
  type: 'num', text: 'Aire a {P} kPa y {T} °C en {V} m³. Masa?', points: 2, unit: 'kg',
  vars: [{ name: 'P', min: 100, max: 300, step: 10 }, { name: 'T', min: 20, max: 80, step: 5 }, { name: 'V', list: [0.5, 1, 2] }],
};
const K_GAS = { formula: 'P*V/(0.287*(T+273.15))', tol: 1 };
const Q_MC = { type: 'mc', text: '¿Unidad de la entalpía específica?', points: 1, options: ['kJ/kg', 'kJ', 'kW', 'K'] };
const K_MC = { correct: 0 };

test('el generador da la misma secuencia con la misma semilla y otra con otra', () => {
  const a = seededRandom('x'), b = seededRandom('x'), c = seededRandom('y');
  const sa = [a(), a(), a()], sb = [b(), b(), b()], sc = [c(), c(), c()];
  assert.deepEqual(sa, sb);
  assert.notDeepEqual(sa, sc);
  assert.ok(sa.every((n) => n >= 0 && n < 1));
});

test('varChoices: rangos con decimales exactos y listas', () => {
  assert.deepEqual(varChoices({ min: 0.1, max: 0.5, step: 0.1 }), [0.1, 0.2, 0.3, 0.4, 0.5]);
  assert.deepEqual(varChoices({ min: 100, max: 120, step: 10 }), [100, 110, 120]);
  assert.deepEqual(varChoices({ list: [0.5, 1, 2] }), [0.5, 1, 2]);
  assert.deepEqual(varChoices({ min: 5, max: 1, step: 1 }), []);
  assert.deepEqual(varChoices({ min: 1, max: 5, step: 0 }), []);
});

test('variantOf: cada alumno, sus datos; el mismo alumno, siempre los mismos', () => {
  const v1 = variantOf(Q_GAS, 'ex1', 'alumnoA', 0);
  assert.deepEqual(variantOf(Q_GAS, 'ex1', 'alumnoA', 0), v1);
  assert.ok(varChoices(Q_GAS.vars[0]).includes(v1.values.P));
  assert.ok([0.5, 1, 2].includes(v1.values.V));
  const distintos = new Set(Array.from({ length: 30 }, (_, i) => JSON.stringify(variantOf(Q_GAS, 'ex1', `al${i}`, 0).values)));
  assert.ok(distintos.size > 20, `30 alumnos deberían tener datos casi todos distintos (${distintos.size})`);
  const mc = variantOf(Q_MC, 'ex1', 'alumnoA', 1);
  assert.deepEqual([...mc.order].sort(), [0, 1, 2, 3]);
});

test('fórmulas: operadores, precedencia, funciones y constantes', () => {
  const f = (s, v = {}) => compileFormula(s, Object.keys(v))(v);
  assert.equal(f('1+2*3'), 7);
  assert.equal(f('(1+2)*3'), 9);
  assert.equal(f('2^3^2'), 512);
  assert.equal(f('-2^2'), -4);
  assert.equal(f('2**3'), 8);
  assert.equal(f('sqrt(16)+max(1, 5, 3)'), 9);
  assert.ok(Math.abs(f('ln(e)') - 1) < 1e-12);
  assert.ok(Math.abs(f('sin(pi/2)') - 1) < 1e-12);
  assert.equal(f('P*V', { P: 200, V: 2 }), 400);
  assert.equal(f('1.5e3/3'), 500);
});

test('fórmulas mal escritas dan un error con código', () => {
  const code = (s, vars = []) => { try { compileFormula(s, vars); return null; } catch (e) { return e.code; } };
  assert.equal(code(''), 'empty');
  assert.equal(code('P*2'), 'var');
  assert.equal(code('foo(2)'), 'func');
  assert.equal(code('(1+2'), 'paren');
  assert.equal(code('2 3'), 'syntax');
  assert.equal(code('2 $ 3'), 'char');
  assert.equal(code('alert(1)'), 'func');
  assert.ok(Number.isNaN(evalFormula('P*', { P: 1 })));
});

test('fillText pone los valores del alumno en el enunciado', () => {
  assert.equal(fillText('A {P} kPa y {T} °C; {X} sigue igual', { P: 150, T: 25.5 }, (n) => String(n).replace('.', ',')),
    'A 150 kPa y 25,5 °C; {X} sigue igual');
});

test('parseAnswer admite coma, punto y notación científica', () => {
  assert.equal(parseAnswer('12,5'), 12.5);
  assert.equal(parseAnswer(' 12.5 '), 12.5);
  assert.equal(parseAnswer('-0,003'), -0.003);
  assert.equal(parseAnswer('1,2e3'), 1200);
  assert.equal(parseAnswer('1,2·10^3'), 1200);
  assert.equal(parseAnswer('1.234,5'), 1234.5);
  assert.equal(parseAnswer('−4'), -4);
  assert.equal(parseAnswer(''), null);
  assert.equal(parseAnswer('doce'), null);
  assert.equal(parseAnswer('1,2,3'), null);
});

test('isClose: tolerancia relativa, y absoluta si la solución es 0', () => {
  assert.ok(isClose(101, 100, 1));
  assert.ok(!isClose(101.5, 100, 1));
  assert.ok(isClose(-99.2, -100, 1));
  assert.ok(isClose(0.004, 0, 1));
  assert.ok(!isClose(0.02, 0, 1));
  assert.ok(!isClose(NaN, 1, 1));
});

test('gradeStudent corrige con los datos de cada alumno', () => {
  const qs = [Q_GAS, Q_MC], key = [K_GAS, K_MC];
  const { values } = variantOf(Q_GAS, 'ex1', 'alA', 0);
  const exact = values.P * values.V / (0.287 * (values.T + 273.15));
  const ok = gradeStudent(qs, key, { 0: roundSig(exact, 4), 1: 0 }, 'ex1', 'alA');
  assert.equal(ok.score, 3);
  assert.equal(ok.total, 3);
  assert.ok(ok.items[0].correct && ok.items[1].correct);
  // La respuesta del alumno A, puesta por otro alumno con otros datos, no le vale.
  let otro = 'alB';
  for (let i = 0; JSON.stringify(variantOf(Q_GAS, 'ex1', otro, 0).values) === JSON.stringify(values); i++) otro = `alB${i}`;
  assert.equal(gradeStudent(qs, key, { 0: roundSig(exact, 4) }, 'ex1', otro).items[0].correct, false);
  const none = gradeStudent(qs, key, {}, 'ex1', 'alA');
  assert.equal(none.score, 0);
  assert.equal(none.items[0].answer, null);
});

test('checkQuestion detecta los errores del editor', () => {
  assert.equal(checkQuestion(Q_GAS, K_GAS), null);
  assert.equal(checkQuestion(Q_MC, K_MC), null);
  assert.equal(checkQuestion({ ...Q_GAS, text: ' ' }, K_GAS).code, 'text');
  assert.equal(checkQuestion(Q_GAS, { formula: 'P*Q', tol: 1 }).code, 'var');
  assert.equal(checkQuestion(Q_GAS, { ...K_GAS, tol: -1 }).code, 'tol');
  assert.equal(checkQuestion({ ...Q_GAS, vars: [{ name: 'sqrt', list: [1] }] }, K_GAS).code, 'varName');
  assert.equal(checkQuestion({ ...Q_GAS, vars: [{ name: 'P', list: [1] }, { name: 'P', list: [2] }] }, K_GAS).code, 'varDup');
  assert.equal(checkQuestion({ ...Q_GAS, vars: [{ name: 'P', min: 3, max: 1, step: 1 }] }, K_GAS).code, 'varRange');
  assert.equal(checkQuestion({ ...Q_MC, options: ['solo una', ''] }, K_MC).code, 'options');
  assert.equal(checkQuestion(Q_MC, { correct: 7 }).code, 'correct');
});
