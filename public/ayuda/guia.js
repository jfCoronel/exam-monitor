// Guía «Test con Google Forms»: página estática con los textos en los diccionarios.
// {name} y {num} se muestran como las marcas que hay que escribir ({nombre} o {name} según el idioma).
import { t, applyI18n, mountLangSwitch } from '../i18n/index.js';
import { $, mountFooter } from '../common.js';

function render() {
  applyI18n(document, { name: `{${t('create.urlVarName')}}`, num: '{num}' });
  document.title = `${t('guide.title')} | ${t('app.name')}`;
}

mountLangSwitch();
mountFooter();
render();
document.addEventListener('langchange', render);
$('#btn-print').addEventListener('click', () => window.print());
