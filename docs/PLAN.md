# Plan de desarrollo hasta la v1.0

Objetivo: una primera versión **operativa** que se distribuya desde GitHub Pages, sin servidor
propio que mantener.

**Definición de "operativa"**: un profesor entra con su cuenta de Google en la URL de Pages, crea
un examen con fProperties y pSolver, proyecta el código, 30–60 alumnos se unen desde la wifi del
aula (eduroam), se supervisa un examen de 2 h, las incidencias aparecen en el panel en menos de
2 s, se exporta el CSV y los datos del examen se pueden borrar. Todo ello comprobado en una
prueba piloto real.

## Estado actual y siguiente paso

*Actualizado el 21/12/2026.* Fases 0, 1 y 2 hechas y publicadas en https://exam-monitor.jfcoronel.org
(primera prueba real el 29/09/2026). Cuestionario propio terminado (v0.8.6: exportar e importar en JSON, que
hacen de banco de preguntas, y corrección al alumno con el examen finalizado). Fase 3 casi terminada.

1. **Siguiente:** lo que queda de la fase 3 (elementos ajenos en la página, panel por nodos) y la verificación en
   Firefox y Safari (fase 4): que usar una web incrustada no cuente como salida.

Notas para retomar en otro equipo:
- Hace falta Node ≥ 22 y Java ≥ 11 en el `PATH` y luego `npm ci`. Con Homebrew:
  `brew install openjdk@21` y en `~/.zshrc` `export PATH="/opt/homebrew/opt/openjdk@21/bin:$PATH"`.
  El CLI de Firebase es dependencia de desarrollo: `npx firebase login` (una vez por equipo) y
  `npx firebase …`. No hace falta `npm i -g`.
- Si `npm ci` falla con `EACCES` en `~/.npm`, hay ficheros de `root` en la caché:
  `sudo chown -R $(whoami) ~/.npm`.
- En local, los emuladores empiezan vacíos: el administrador es `admin@example.com` (en la ventana
  de Google del emulador, «Add new account»), no la cuenta real.
- Para probar en navegador se usa Playwright con el Chrome instalado
  (`chromium.launch({ channel: 'chrome' })`) contra `npm run dev`. Chromium headless siempre dice
  que tiene el foco, así que para simular una salida se sobrescribe `document.hasFocus` desde el test.
- DNS de `jfcoronel.org` en Cloudflare: el CNAME `exam-monitor` en modo "solo DNS".

## Decisiones tomadas

| Tema | Decisión | Motivo |
|---|---|---|
| Alojamiento del frontend | GitHub Pages, repo público `jfCoronel/exam-monitor` | Gratis, sin mantenimiento, HTTPS incluido (PWA instalable). |
| Tiempo real y datos | **Firebase Realtime Database**, región `europe-west1` | Pages no ejecuta Node. RTDB tiene plan gratuito sin pausas, `onDisconnect()` resuelve la presencia y las reglas de seguridad sustituyen la validación del servidor. |
| Autenticación | Alumno: Firebase Anonymous Auth. Profesor: Google Sign-In | El token anónimo persiste en IndexedDB igual que hoy en localStorage. Resuelve el pendiente de cuentas de profesor. |
| Sin build | SDK de Firebase como módulos ES desde `www.gstatic.com/firebasejs/<versión>/…` | Se mantiene HTML + JS vanilla sin empaquetador. |
| Idiomas | Interfaz bilingüe **español e inglés** desde la fase 2 | Ver "Internacionalización". |
| Servidor Node | Se conserva en la etiqueta `v0.1.0-node` y se elimina de `main` al terminar la fase 2 | Un solo camino de despliegue. |
| Proyecto Firebase | `exam-monitor-jfc` (nombre visible "exam-monitor"), cuenta jfcoroneltoro@gmail.com, plan Blaze | El ID `exam-monitor` ya estaba cogido en Google Cloud y los ID no se pueden cambiar. |
| Dominio | `exam-monitor.jfcoronel.org` (fichero `public/CNAME`, registro CNAME a `jfcoronel.github.io`) | Mismo *site* que `fproperties.jfcoronel.org` y `psolver.jfcoronel.org`: los iframes no son de terceros y no sufren el particionado de almacenamiento de Safari/Chrome. |

### Hechos ya comprobados (27/09/2026)

- `fproperties.jfcoronel.org` y `psolver.jfcoronel.org` se sirven desde GitHub Pages **sin**
  `X-Frame-Options` ni `Content-Security-Policy`: se pueden incrustar en iframe. (Pendiente nº 1
  de CLAUDE.md, resuelto para estas dos herramientas.)
- El smoke test del servidor Node pasa 17/17.

### Límites de Firebase a tener en cuenta

- La cuenta es de **pago por uso (Blaze)**, pero cada proyecto nuevo nace en Spark hasta que se
  vincula a la cuenta de facturación desde la consola. En Spark el límite es de **100 conexiones
  simultáneas**; en Blaze, 200 000. Para este volumen el coste es de céntimos al mes.
- Conviene poner una **alerta de presupuesto** (p. ej. 5 €) en Google Cloud Billing.
- Con Blaze hay Cloud Functions disponibles, pero la v1.0 no las usa: todo lo "de servidor" se
  hace con reglas de seguridad o en el cliente del profesor (que es de confianza). Candidatas para
  después: fin automático y borrado programado de exámenes antiguos.

## Modelo de datos en RTDB

```
/codes/{code}                      { examId, ownerUid }            solo exámenes no finalizados
/exams/{examId}/meta               { name, durationMin, mode, tools, toleranceMs, alertText,
                                     status, code, ownerUid, createdAt, startedAt, endedAt }
/exams/{examId}/students/{uid}     { name, code, joinedAt }          code = prueba de que lo conoce
/exams/{examId}/presence/{uid}     { online, changedAt }            con onDisconnect()
/exams/{examId}/events/{uid}/{clientId}
                                   { type, ts: SERVER_TIMESTAMP, clientTs, durationMs?, reason? }
/teachers/{uid}/exams/{examId}     { name, code, createdAt }
```

Equivalencias con el protocolo actual:

| Hoy (Node) | Con RTDB |
|---|---|
| `UNIQUE(student_id, client_id)` | `clientId` es la clave del evento; regla `!data.exists()` (escritura única). |
| `ts` hora del servidor | `ServerValue.TIMESTAMP`, validado con `newData.child('ts').val() === now`. |
| `serverNow` para el reloj | `.info/serverTimeOffset`. |
| Solo eventos con examen `active` | Regla que lee `meta/status`. |
| `infraction` calculado en el servidor | Se calcula en el panel del profesor a partir de los datos guardados. Mejor aún: la duración se obtiene de los `ts` de servidor de `away_start`/`away_end`, no del `durationMs` que manda el alumno. |
| `disconnected` / `reconnected` | `onDisconnect()` escribe presencia y un evento `disconnected` con clave preasignada; al reconectar, el alumno escribe `reconnected`. |
| `page_leave` por `sendBeacon` | `onDisconnect()` cubre el cierre. Probar además `sendBeacon` a la API REST de RTDB (`POST …/events/{uid}.json?auth=<idToken>`). |
| Unicidad del código | Actualización multirruta (`codes`, `meta`, `teachers`) que las reglas rechazan entera si el código está en uso por un examen no finalizado. |
| CSV en el servidor | Se genera en el navegador del profesor (Blob + descarga). |

## Fases

### Fase 0 — Repositorio (hecha)

- [x] Repo público `jfCoronel/exam-monitor`, rama `main`, etiqueta `v0.1.0-node`.
- [x] Verificado que las herramientas se pueden incrustar.

### Fase 1 — Proyecto Firebase y reglas de seguridad (hecha)

Entorno local: `firebase-tools` es dependencia de desarrollo (`npx firebase …`); Java de Homebrew
en `/opt/homebrew/opt/openjdk@21/bin` (en el `PATH` vía `~/.zshrc`). Node 24 LTS.

- [x] Proyecto `exam-monitor-jfc` y app web creados con el CLI.
- [x] `firebase.json`, `.firebaserc`, `database.rules.json` y `public/firebase-config.js` (la config
      web es pública; la seguridad está en las reglas).
- [x] Reglas: el alumno solo escribe en sus propios nodos; tipos de evento válidos; `ts` = hora del
      servidor; eventos solo con el examen `active`; solo el propietario cambia `status` y en qué
      orden; la configuración del examen es inmutable; `/codes` se lee por clave pero no se lista.
- [x] Tests de reglas con el emulador: `npm test` (46 casos).
- [x] **Consola de Firebase** (manual): crear la Realtime Database en `europe-west1` (el CLI no crea
      la instancia por defecto), activar Anonymous y Google en Authentication, añadir
      `exam-monitor.jfcoronel.org` a los dominios autorizados, vincular la facturación.
- [x] Desplegar reglas: `npx firebase deploy --only database`.
- [x] ~~Restringir a `@us.es`~~: sustituido por la lista de profesores autorizados (fase 3).
- [x] Comprobar en el emulador que `onDisconnect()` pasa las reglas (se evalúan al registrarlo).

**Hecho cuando**: los tests de reglas pasan y cubren cada regla de la sección "Reglas" de
CLAUDE.md.

### Fase 2 — Migrar el frontend y publicar en Pages (hecha; prueba real en Pages el 29/09/2026)

Verificado en local con Chrome (Playwright + emuladores): crear, unirse, iniciar, entrar con
fProperties en iframe, salir y volver (aviso + incidencia en el panel), cambio de idioma, CSV,
recarga del panel y fin. `npm run smoke`: 33 comprobaciones.

- [x] `public/backend.js`: única capa que habla con Firebase (crear examen, unirse, sesión,
      suscripciones, enviar evento, iniciar/finalizar). El resto del código no importa Firebase.
- [x] Alumno: unirse, sala de espera, examen y monitor de foco sobre `backend.js`. Mantener la cola
      en localStorage solo para sobrevivir a recargas (RTDB ya encola escrituras sin conexión en
      memoria).
- [x] **Internacionalización** (ver abajo) desde el primer fichero migrado, no al final.
- [x] Profesor: inicio de sesión con Google, lista "mis exámenes" desde `/teachers/{uid}`, panel en
      vivo, CSV en el cliente.
- [x] **Rutas relativas** en todo: hoy hay rutas absolutas (`/common.js`, `/profesor/…`, `sw.js`,
      `start_url` y `scope` del manifest). Con el dominio propio funcionarían, pero las relativas
      permiten servirlo también desde `jfcoronel.github.io/exam-monitor/` y en local.
- [x] DNS: registro CNAME `exam-monitor` → `jfcoronel.github.io` y dominio configurado en Pages
      con HTTPS obligatorio.
- [x] Service worker: versión de caché ligada a la versión de la app; no cachear peticiones a
      Firebase.
- [x] Workflow de GitHub Actions que publica `public/` en Pages (y, si se quiere, despliega reglas
      con `firebase deploy --only database`).
- [x] Reescribir `scripts/smoke-test.js` contra el emulador. Eliminar `server/` y las dependencias
      de Node del runtime.
- [x] Actualizar README y CLAUDE.md (stack, protocolo, despliegue).

**Hecho cuando**: el flujo completo (crear → unirse → iniciar → salir y volver → finalizar →
CSV) funciona en la URL de Pages con dos navegadores reales.

#### Internacionalización (español e inglés)

- Diccionarios como módulos ES sin build: `public/i18n/es.js` y `public/i18n/en.js`, con las mismas
  claves. Función `t(clave, params)` en `public/i18n/index.js`, con interpolación (`{name}`) y
  plurales mediante `Intl.PluralRules`.
- HTML con atributos `data-i18n` (texto), `data-i18n-attr` (placeholder, aria-label, title);
  una función aplica las traducciones al cargar y al cambiar de idioma.
- Idioma elegido: `localStorage` → `navigator.languages` → español por defecto. Selector ES/EN
  visible en la cabecera de todas las pantallas; actualiza `<html lang>`.
- Fechas, horas y duraciones con `Intl.DateTimeFormat`/`Intl.RelativeTimeFormat` según el idioma.
- Los datos guardados no dependen del idioma: tipos de evento y motivos se guardan como códigos
  (`reason: 'hidden'`, `'blur'`, `'tool:fProperties'`…) y se traducen al mostrarlos. El CSV sale en el
  idioma del profesor.
- Los errores de las reglas llegan como `permission_denied`: el cliente comprueba antes lo que puede
  (código de 6 cifras, nombre) y traduce cada fallo a un mensaje que dice qué pasa y cómo arreglarlo.
- El texto de aviso del examen lo escribe el profesor; el texto por defecto sale en el idioma del
  profesor al crear el examen.
- `manifest.webmanifest`: uno por idioma no merece la pena; nombre neutro "Exam Monitor".
- Test sencillo que falla si `es.js` y `en.js` no tienen exactamente las mismas claves.

### Fase 3 — Robustez durante el examen

- [x] Control de quién puede crear exámenes: solicitud de acceso, aprobación en `/admin/`, lista de
      profesores autorizados en las reglas (29/09/2026, v0.3.0).
- [x] Botón «Terminar examen» para el alumno: registra la hora, detiene la supervisión y no se
      puede deshacer; en el panel, «Terminó HH:MM» y contador «han terminado» (v0.4.0).
- [x] Pie con copyright, versión y enlace a jfcoronel.org; icono (círculos concéntricos) en la cabecera.

- [x] Aviso al volver siempre, con el tiempo fuera y "puedes continuar" (breve si no llega a la
      tolerancia); diálogo al salir de pantalla completa con botón para volver. Pedido tras la
      primera prueba real (29/09/2026).

- [x] **Fin automático** al agotarse el tiempo, con 2 min de cortesía: el alumno deja de supervisar, el
      panel finaliza el examen y las reglas rechazan eventos fuera de plazo. El profesor puede cambiar la
      duración hasta finalizar (v0.5.0).
- [x] Número de orden de cada alumno, visible para él, en el panel y en el CSV (v0.5.0).
- [x] Panel: desplegable «Mostrar» (todos, requieren atención, fuera ahora, con incidencias, sin conexión,
      sin entrar, en el examen, han terminado) en lugar de «Solo con incidencias», pensado para proyectarlo;
      el registro de incidencias pasa abajo, plegable (v0.5.0).
- [x] Barra del alumno rediseñada: roja, icono y herramientas a la izquierda; nº, nombre, «Terminar» y
      reloj a la derecha (v0.5.0).
- [x] Quitado el modo ventana: cada uso de la herramienta contaba como salida. Solo queda el modo
      pestaña hasta que exista la extensión de navegador (v0.5.1).
- [x] Extensiones de IA que meten su chat dentro de la página: si el foco está en un elemento o iframe
      que no es del examen, cuenta como salida con motivo «extensión» (v0.5.2).
- [x] Avisar en el panel (ámbar) si aparecen en la página del examen elementos que no son nuestros, aunque el
      alumno no llegue a escribir en ellos (v0.8.7): se revisan en cada sondeo los hijos de `<html>` y `<body>`;
      sin gestores de contraseñas ni traductores. El alumno ve un aviso. Probado con Playwright y Chrome.
      Con Sider real (21/12/2026): mete `<chatgpt-sidebar>` antes de que arranque la página; nuestros elementos
      van marcados con `data-own` (v0.8.8). En la sala de espera se le pide que la desactive antes de entrar.
      Opción por examen (por defecto, sí) para no dejar entrar con ella; el profesor puede «Dejar entrar» (v0.8.9).
      Comprobado con Sider real el 21/12/2026 (v0.8.9): aviso y bloqueo en la espera, «Dejar entrar» y registro.
- [ ] fProperties y pSolver avisan por `postMessage` a la página del examen si una extensión les mete
      elementos (desde fuera no se ve dentro de sus iframes). Solo cubre extensiones que actúan dentro del iframe
      y no en la página principal; en otras webs no se puede (lo cubriría la extensión de navegador). Aplazado.
- [ ] Probar a mano con extensiones de chat flotante (Sider, Monica, Merlin) en Chrome y Edge.
- [x] Profesores con correo y contraseña además de Google, con verificación del correo obligatoria y
      «¿Has olvidado la contraseña?» (v0.6.0). Hay que activar el método en la consola de Firebase.
- [x] Herramientas favoritas en crear examen: fProperties y pSolver de partida, ☆ para guardar otras,
      guardadas en la cuenta del profesor (v0.6.0).
- [x] Remitente de los correos de verificación y de contraseña: noreply@jfcoronel.org (dominio personalizado en
      Firebase, registros SPF, DKIM y DMARC en Cloudflare). Comprobado el 21/12/2026 en Outlook de la US: llega a
      la bandeja de entrada. Falta comprobarlo en Gmail.
- [x] **Iframe bloqueado** (v0.7.0): botón «Probar» en crear examen, que abre la web en un iframe como
      la verá el alumno; y aviso al alumno con «Reintentar» si una herramienta no carga en 20 s. Un
      iframe bloqueado por `X-Frame-Options`/`frame-ancestors` no se puede detectar desde la página
      (dispara `load` igual y no se leen sus cabeceras; comprobado en Chrome): por eso la vista previa.
      Blackboard de la US (ev.us.es) y Moodle por defecto no se dejan incrustar.
- [x] Cambiar las herramientas durante el examen desde el panel (v0.7.0). El alumno no pierde lo hecho
      en las que siguen. Comprobado a mano el 21/12/2026: quitar la herramienta que tiene el foco no da una
      salida falsa.
- [x] `{nombre}` y `{num}` en la URL de una herramienta, sustituidos por los datos de cada alumno: tests tipo
      test con Google Forms (orden aleatorio, enlace rellenado previamente) cruzables con el panel (v0.7.5). Conversión automática del enlace, ayuda, formulario sin sesión de Google y sin ventanas emergentes (v0.7.6). Guía «Exámenes con Google Forms» en public/ayuda/, enlazada desde el editor de herramientas e imprimible como PDF (v0.7.7).
- [x] Preparar el examen antes: en espera se edita toda la configuración («Editar examen») y la lista muestra el
      estado de cada examen, con los que están en espera arriba (v0.7.8).
- [x] Recarga durante el examen: vuelve directamente a la vista de examen, supervisado desde que carga la página
      (`enteredKey` en alumno.js); registra `exam_enter` y pide volver a pantalla completa con un diálogo (v0.8.5).
      Probado con Playwright y Chrome contra los emuladores.
- [x] Tras publicar, Safari reutilizaba hasta 10 min los JS y CSS viejos (GitHub Pages manda `max-age=600`):
      el service worker pide con `cache: 'no-cache'` y se registra en todas las páginas (v0.8.4). Comprobado
      el 21/12/2026: Safari muestra la 0.8.5 con un Cmd+R normal.
- [x] Alumno que se une dos veces (otro navegador, almacenamiento borrado): el panel avisa de los nombres
      repetidos (sin mayúsculas, tildes ni espacios de más) en un recuadro ámbar y en cada tarjeta (v0.8.7).
- [x] Panel: actualizaciones por nodo en lugar de re-renderizar cada segundo (accesibilidad, pendiente nº 7):
      cada nodo se toca solo si cambia y las tarjetas son elementos fijos por alumno (`syncCards()`, v0.8.9).
- [x] Navegador automatizado (`navigator.webdriver`: Playwright, Selenium, agentes que lo manejan): se trata como una
      extensión (aviso, bloqueo de la entrada y «Dejar entrar»), v0.8.9. No lo ve si el agente se conecta a un Chrome
      normal abierto con depuración remota.
      Comprobado a mano el 21/12/2026: controlar la página desde fuera (otro programa) se detecta.

### Fase 4 — Verificación en navegadores y piloto

- [ ] Comprobar en **Firefox y Safari** (macOS e iPadOS) que `document.hasFocus()` sigue siendo
      `true` con el foco dentro del iframe. Si falla en alguno, documentarlo y decidir si se admite.
- [ ] Tests de navegador con Playwright contra el emulador (sobrescribir `document.hasFocus`, que
      Chromium headless emula siempre como `true`).
- [ ] Prueba de carga: 60 clientes simulados conectados a la vez durante 2 h.
- [ ] **Piloto** con 5–10 personas en un aula real con eduroam, con fProperties y pSolver.
      Anotar falsos positivos (notificaciones del sistema, cambio de wifi, suspensión del portátil).

### Fase 5 — Publicación v1.0

- [ ] Texto informativo RGPD en la pantalla de unión y en el README, revisado con el DPD de la US.
      Firebase (Google) actúa como encargado del tratamiento, datos en la UE.
- [x] Borrado de datos: botón "Borrar examen" en el panel.
- [ ] Borrado automático de exámenes de más de N días al abrir el panel (sin Cloud Functions).
- [ ] Guía de despliegue para otro profesor o centro (crear su propio proyecto Firebase y pegar la
      config).
- [ ] Etiqueta `v1.0.0` y release en GitHub.

## Preguntas propias (en curso, diciembre de 2026)

Hecho en la v0.8.0: preguntas numéricas con datos aleatorios por alumno, opción múltiple, rellenar huecos
(alternativas con `;`), orden de preguntas por alumno, duplicar examen, «Nuevo examen» solo con el nombre (se prepara
en el panel: una sola página para preparar y aplicar), entregar las preguntas sin terminar el examen y hojas de
revisión por alumno (imprimir o PDF). Idea del autor: usarlo también como prueba corta de clase (10 min) al cerrar cada
bloque de una asignatura.

Siguientes pasos al retomar:
- [x] Recoger lo que haya visto el autor al probar la v0.8.0: «Webs» y «Cuestionario» como nombres, ejemplos bajo
  el enunciado, vista previa de huecos sin soluciones (v0.8.1).
- [x] Banco de preguntas: decidido el 21/12/2026 hacerlo con ficheros JSON (uno por asignatura o bloque) en lugar de
  dentro de la app. Se eligen qué preguntas exportar, se amplía un fichero existente sin repetir y al importar se
  eligen cuáles añadir (v0.8.6). Si más adelante hace falta buscar entre todas, el banco puede usar el mismo formato.
- [x] Exportar e importar preguntas en un fichero JSON para compartirlas con otros profesores (v0.8.6).
- [ ] Compartir preguntas directamente entre cuentas (sin pasar por un fichero).
- [x] El alumno puede ver su nota al entregar (opción por examen, la calcula el panel: v0.8.2).
- [x] Ver también las soluciones, como ejercicio de clase: el alumno ve su hoja corregida solo con el examen finalizado
  (opción por examen, v0.8.6).
- [ ] Más adelante: informe PDF del examen completo (punto 11) y varios supervisores (punto 12).
- [ ] **Novedades visibles para los usuarios**: registro de cambios de cada versión publicada (página «Novedades»
  enlazada desde el pie, junto a la versión; en español e inglés, en palabras del profesor, no técnicas). Empezar con
  la v0.8.0 y añadir una entrada en cada publicación (añadirlo a la convención de subir versión en CLAUDE.md).

## Después de la v1.0

- Extensión de navegador (Manifest V3) para que el modo ventana sepa en qué pestaña está el alumno
  (pendiente nº 3). Con ella vuelve el modo ventana (`meta.mode = 'ventana'`), quitado en la v0.5.1.
- Varios profesores supervisando el mismo examen.
- Firebase App Check para limitar abusos de `/codes` y de la unión a exámenes (pendiente nº 8).
- Modo oscuro (pendiente nº 9).
