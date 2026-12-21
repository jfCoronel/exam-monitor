// Utilidades compartidas por la PWA del alumno y el panel del profesor. Sin DOM salvo $.
import { t, locale } from './i18n/index.js';
import { VERSION } from './version.js';

export const $ = (sel, root = document) => root.querySelector(sel);

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Id aleatorio válido como clave de RTDB ([A-Za-z0-9_-]). */
export const uid = () => (globalThis.crypto?.randomUUID
  ? crypto.randomUUID()
  : String(Date.now()) + Math.random().toString(16).slice(2));

/**
 * URL de una herramienta para un alumno concreto: cambia {nombre} (o {name}) y {num} por su nombre y su
 * número de orden, para que la web reciba sus datos (p. ej. un formulario de Google con enlace rellenado
 * previamente). También acepta las marcas codificadas (%7Bnombre%7D), por si el navegador las cambió.
 */
export function toolUrlFor(url, { name = '', num = '' } = {}) {
  const val = { nombre: name, name, num: num ?? '' };
  return String(url).replace(/\{(nombre|name|num)\}|%7B(nombre|name|num)%7D/gi,
    (m, a, b) => encodeURIComponent(String(val[(a || b).toLowerCase()] ?? '')));
}

// ---------- Formularios de Google ----------
const FORM_RE = /^https:\/\/docs\.google\.com\/forms\/(?:u\/\d+\/)?d\/e\/([\w-]+)\/(?:viewform|formResponse)\b/;

/** La URL es un formulario de Google (se carga sin la sesión de Google del navegador, ver alumno.js). */
export const isGoogleForm = (url) => FORM_RE.test(String(url));

/**
 * Prepara el iframe de un formulario de Google:
 * - `credentialless`: sin la sesión de Google del navegador (Chrome), así no muestra el correo del alumno.
 * - `sandbox` sin `allow-popups` ni `allow-top-navigation`: no puede abrir pestañas («Ver puntuación»,
 *   «Iniciar sesión») ni sacar al alumno de la página del examen.
 */
export function prepareFormFrame(f) {
  f.setAttribute('credentialless', '');
  f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
}

/** Enlace corto de formulario (forms.gle): no se puede convertir desde aquí, hay que abrirlo. */
export const isShortFormLink = (url) => /^https?:\/\/forms\.gle\//.test(String(url));

/**
 * Deja un enlace de formulario de Google listo para el examen: `?embedded=true` (sin la cabecera de
 * Google) y, si es un enlace rellenado previamente, sus campos `entry.N`; quita lo demás (usp=dialog…).
 * Las marcas {nombre}/{name}/{num} quedan legibles aunque Google las devuelva codificadas.
 * Cualquier otra URL se devuelve igual.
 */
export function googleFormUrl(raw) {
  const s = String(raw).trim();
  const m = s.match(FORM_RE);
  if (!m) return s;
  let u;
  try { u = new URL(s); } catch { return s; }
  const entries = [...u.searchParams].filter(([k]) => /^entry\.\d+(_sentinel)?$/.test(k));
  const enc = (v) => encodeURIComponent(v).replace(/%7B(nombre|name|num)%7D/gi, (x, k) => `{${k.toLowerCase()}}`);
  const q = ['embedded=true', ...(entries.length ? ['usp=pp_url'] : []), ...entries.map(([k, v]) => `${k}=${enc(v)}`)];
  return `https://docs.google.com/forms/d/e/${m[1]}/viewform?${q.join('&')}`;
}

/** La URL lleva alguna marca de datos del alumno. */
export const hasStudentVars = (url) => /\{(nombre|name|num)\}|%7B(nombre|name|num)%7D/i.test(String(url));

/** Número para mostrar con la coma o el punto del idioma, sin separador de miles. */
export const fmtNum = (n) => (Number.isFinite(n)
  ? n.toLocaleString(locale(), { maximumFractionDigits: 10, useGrouping: false }) : '—');

/** Nota del cuestionario: { score: 7.5, total: 10 } -> "7,5 / 10" (con la coma o el punto del idioma). */
export function fmtGrade({ score, total }) {
  const n = (x) => Number(x).toLocaleString(locale(), { maximumFractionDigits: 2, useGrouping: false });
  return `${n(score)} / ${n(total)}`;
}

/** 83 s -> "1 min 23 s" */
export function fmtDur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return t('dur.s', { s });
  const m = Math.floor(s / 60);
  return s % 60 ? t('dur.ms', { m, s: s % 60 }) : t('dur.m', { m });
}

/** Cuenta atrás: 5025 s -> "1:23:45" */
export function fmtClock(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

export const fmtHM = (ms) => new Date(ms).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
export const fmtTime = (ms) => new Date(ms).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const fmtDateTime = (ms) => new Date(ms).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' });

// ---------- Tiempo del examen ----------
// Al agotarse la duración hay un margen de cortesía; después el examen se cierra solo.
// Las reglas de eventos usan el mismo margen (120000 en database.rules.json).
export const GRACE_MS = 2 * 60_000;

/** Hora (del servidor) a la que se agota el tiempo, o null si el examen no ha empezado. */
export const examEndsAt = (exam) => (exam?.startedAt ? exam.startedAt + exam.durationMin * 60_000 : null);

/** Hora a la que termina la cortesía y el examen queda cerrado. */
export const examClosesAt = (exam) => (exam?.startedAt ? examEndsAt(exam) + GRACE_MS : null);

/** "Nº 7 · Ana López"; sin número en exámenes anteriores a la v0.5.0. */
export const studentLabel = (s) => (s.num ? t('common.studentNum', { num: s.num, name: s.name }) : s.name);

// ---------- Eventos ----------
// Los datos guardados no dependen del idioma: type y reason son códigos que se traducen al mostrarlos.
// reason: 'hidden' | 'blur' | 'extension' (foco en algo que no es del examen). 'window' y 'tool:<nombre>' solo aparecen en exámenes del antiguo modo
// ventana (quitado en la v0.5.1); se siguen traduciendo para poder ver esos registros.
export const CLIENT_EVENTS = ['exam_enter', 'away_start', 'away_end', 'fullscreen_exit', 'page_leave', 'disconnected', 'reconnected', 'exam_submit', 'quiz_submit'];

/** Hora real del hecho: la del cliente (corregida con el offset) si la hay; si no, la del servidor. */
export const eventTime = (e) => e.clientTs ?? e.ts;

/** Es incidencia un away_end que llega a la tolerancia, o cerrar/recargar la página. */
export const isInfraction = (e, exam) =>
  (e.type === 'away_end' && (e.durationMs ?? 0) >= (exam?.toleranceMs ?? 0)) || e.type === 'page_leave';

export const isNotable = (e, exam) =>
  isInfraction(e, exam) || ['page_leave', 'disconnected', 'fullscreen_exit', 'foreign_element'].includes(e.type);

export function reasonText(reason) {
  if (!reason) return t('reason.blur');
  if (reason.startsWith('tool:')) return t('reason.tool', { name: reason.slice(5) });
  return t(`reason.${reason}`);
}

/** Marca de «navegador controlado por un programa» (navigator.webdriver) en la lista de elementos ajenos. */
export const WEBDRIVER = '[webdriver]';
/** '<a> [webdriver]' -> texto para mostrar: los elementos tal cual, la marca traducida. */
export const extLabel = (what) => String(what ?? '').split(' ').filter(Boolean)
  .map((w) => (w === WEBDRIVER ? t('ext.webdriver') : w)).join(' · ');

export function eventText(e) {
  switch (e.type) {
    case 'away_start': return t('ev.away_start', { reason: reasonText(e.reason) });
    case 'away_end': return t('ev.away_end', { dur: fmtDur(e.durationMs ?? 0) });
    case 'foreign_element': return t('ev.foreign_element', { what: extLabel(e.what) || '?' });
    default: return t(`ev.${e.type}`);
  }
}

/** Pie común: copyright, versión y enlace a jfcoronel.org. No se traduce. */
export function mountFooter(root = document) {
  for (const el of root.querySelectorAll('.site-footer')) {
    el.innerHTML = `© 2026 Juan F. Coronel · Exam Monitor v${VERSION} · <a href="https://jfcoronel.org" target="_blank" rel="noopener">jfcoronel.org</a>`;
  }
  registerServiceWorker();
}

/**
 * Service worker en todas las páginas (todas montan el pie), no solo en la del alumno: es lo que hace que,
 * tras publicar, se vea la versión nueva al recargar (ver sw.js). Su ruta, relativa a este módulo.
 */
function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  navigator.serviceWorker.register(new URL('./sw.js', import.meta.url)).catch(() => {});
}
