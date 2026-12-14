// Utilidades de common.js que no necesitan el emulador.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toolUrlFor } from '../public/common.js';

const FORM = 'https://docs.google.com/forms/d/e/X/viewform?usp=pp_url';

test('toolUrlFor cambia {nombre} y {num} por los datos del alumno, codificados', () => {
  assert.equal(toolUrlFor(`${FORM}&entry.1={nombre}&entry.2={num}`, { name: 'Ana López & Cía', num: 7 }),
    `${FORM}&entry.1=Ana%20L%C3%B3pez%20%26%20C%C3%ADa&entry.2=7`);
});

test('toolUrlFor acepta {name} y las marcas codificadas por el navegador', () => {
  assert.equal(toolUrlFor('https://x.org/%7Bname%7D/a?n=%7Bnum%7D', { name: 'Luis', num: 3 }), 'https://x.org/Luis/a?n=3');
});

test('toolUrlFor deja igual una URL sin marcas y no rompe sin número', () => {
  assert.equal(toolUrlFor('https://fproperties.jfcoronel.org/', { name: 'Ana', num: 1 }), 'https://fproperties.jfcoronel.org/');
  assert.equal(toolUrlFor('https://x.org/?n={num}', { name: 'Ana' }), 'https://x.org/?n=');
});
