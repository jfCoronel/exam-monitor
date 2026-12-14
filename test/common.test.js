// Utilidades de common.js que no necesitan el emulador.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toolUrlFor, googleFormUrl, isGoogleForm, isShortFormLink, hasStudentVars } from '../public/common.js';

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

test('googleFormUrl deja un enlace de formulario listo para el examen', () => {
  const base = 'https://docs.google.com/forms/d/e/1FAIpQ-x_Y/viewform';
  assert.equal(googleFormUrl(`${base}?usp=dialog`), `${base}?embedded=true`);
  assert.equal(googleFormUrl(`${base}?usp=pp_url&entry.111=%7Bnombre%7D&entry.222=%7Bnum%7D`),
    `${base}?embedded=true&usp=pp_url&entry.111={nombre}&entry.222={num}`);
  assert.equal(googleFormUrl('https://docs.google.com/forms/u/0/d/e/1FAIpQ-x_Y/viewform?usp=pp_url&entry.5=Ana+L%C3%B3pez'),
    `${base}?embedded=true&usp=pp_url&entry.5=Ana%20L%C3%B3pez`);
  assert.equal(googleFormUrl(`${base}?embedded=true&usp=pp_url&entry.1={nombre}`), `${base}?embedded=true&usp=pp_url&entry.1={nombre}`);
  assert.equal(googleFormUrl('https://fproperties.jfcoronel.org/'), 'https://fproperties.jfcoronel.org/');
});

test('isGoogleForm, isShortFormLink y hasStudentVars', () => {
  assert.ok(isGoogleForm('https://docs.google.com/forms/d/e/AB/viewform?embedded=true'));
  assert.ok(!isGoogleForm('https://docs.google.com/document/d/AB/edit'));
  assert.ok(isShortFormLink('https://forms.gle/abc123'));
  assert.ok(hasStudentVars('https://x.org/?a=%7Bnum%7D') && hasStudentVars('https://x.org/?a={nombre}'));
  assert.ok(!hasStudentVars('https://x.org/?a=Ana'));
});
