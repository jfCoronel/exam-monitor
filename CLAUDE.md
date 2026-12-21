# CLAUDE.md

Contexto para continuar este proyecto con Claude Code. Léelo antes de tocar código.
El plan hasta la v1.0 está en [docs/PLAN.md](docs/PLAN.md).

## Qué es

PWA para exámenes **presenciales**. Los alumnos solo pueden usar ciertas herramientas web
(p. ej. fProperties, pSolver). La app detecta cuándo el alumno saca el foco de la página del
examen, le avisa al volver y lo registra; el profesor lo ve en tiempo real.

No es un "lockdown browser": no bloquea nada, **detecta y registra**. El profesor está en el aula.

## Stack y despliegue

- Frontend estático en **GitHub Pages** (`https://exam-monitor.jfcoronel.org`, CNAME en Cloudflare,
  solo DNS). El workflow `.github/workflows/ci.yml` pasa los tests y publica `public/` en cada push a `main`.
- **Firebase** (proyecto `exam-monitor-jfc`, cuenta jfcoroneltoro@gmail.com, región `europe-west1`):
  Realtime Database + Auth (Google o correo y contraseña para profesores, anónimo para alumnos). No hay servidor propio.
  La versión anterior con servidor Node está en la etiqueta `v0.1.0-node`.
- HTML + CSS + JS vanilla con módulos ES. **Sin build, sin framework.** El SDK de Firebase llega
  por un import map en cada HTML (`firebase/app` → gstatic). En Node, el mismo import resuelve al
  paquete npm, así que `public/backend.js` funciona en los dos sitios. La versión del import map
  debe coincidir con la de `firebase` en package.json (lo comprueba un test).
- Node ≥ 22 solo para herramientas: `firebase-tools` (dependencia de desarrollo, `npx firebase`),
  emuladores (necesitan Java) y tests.

```bash
npm run dev          # emuladores + servidor estático en http://localhost:8080 (usa los emuladores)
npm test             # reglas de seguridad + i18n (emulador de RTDB)
npm run smoke        # E2E sin navegador: profesor y alumnos simulados contra los emuladores
npm run deploy:rules # publica database.rules.json en el proyecto real
```

En `localhost` la app usa los emuladores (proyecto `demo-foco`); con `?prod` en la URL usa el real.

## Estructura

```
database.rules.json     Reglas de seguridad de RTDB: toda la validación "de servidor" está aquí
public/backend.js       Única capa que habla con Firebase (sin DOM)
public/firebase-config.js  Config web (pública) y de emuladores
public/common.js        Utilidades: esc(), formatos, isInfraction(), textos de eventos
public/quiz.js          Preguntas propias, lógica pura (sin DOM): datos aleatorios, fórmulas, huecos, corrección
public/i18n/            index.js (t, applyI18n, selector), es.js, en.js
public/alumno/          PWA del alumno (unirse, sala de espera, examen, monitor de foco; quiz-view.js: pestaña «Cuestionario»)
public/signin.js        Acceso del profesor (Google, o correo y contraseña con verificación); lo usan profesor/ y admin/
public/profesor/        Acceso, lista de exámenes y «Nuevo examen» (index.html, crear.js: solo el nombre),
                        página del examen para prepararlo y supervisarlo (panel.*),
                        editor de herramientas compartido (tools-editor.js: filas, favoritas, «Probar»),
                        editor de preguntas (quiz-editor.js)
public/sw.js            Service worker (red primero, caché de respaldo); rutas relativas
public/admin/           Administración: solicitudes y profesores autorizados
public/ayuda/           Guías para el profesor (google-forms.html: exámenes con Google Forms; textos `guide.*`)
public/version.js       Versión de la app (única fuente; se muestra en el pie)
scripts/smoke-test.js   E2E con backend.js en Node
scripts/seed-emulator.js  Datos de partida en el emulador (admin y profesor de prueba)
scripts/dev-server.js   Servidor estático de desarrollo
test/                   rules.test.js (emulador), quiz.test.js, i18n.test.js, version.test.js
```

Todas las rutas son **relativas** (la app funciona en un dominio propio, en un subdirectorio y en local).

## Modelo de datos (RTDB)

```
/codes/{code}                      { examId, ownerUid }        solo exámenes no finalizados
/exams/{examId}/meta               { name, durationMin, mode, tools[], toleranceMs, alertText,
                                     status, code, ownerUid, createdAt, startedAt?, endedAt?, shuffle?, showGrade?, showSolutions?, blockExtensions? }
/exams/{examId}/questions/{i}      { type: num|mc|gap, text, points, unit?, vars?[], options?[] }
/exams/{examId}/key/{i}            num { formula, tol } · mc { correct } · gap { tol, gaps[] }   profesor (alumno: ver showSolutions)
/exams/{examId}/answers/{uid}/{i}  número (num, mc) | { hueco: texto } (gap)
/exams/{examId}/quizSubmitted/{uid} ts                         entregó las preguntas (una sola vez)
/exams/{examId}/grades/{uid}       { score, total }            nota que ve el alumno (la escribe el panel)
/exams/{examId}/extensions/{uid}   '<a> <b>'                   extensiones en la página antes de entrar (las escribe el alumno)
/exams/{examId}/extAllowed/{uid}   true                        «Dejar entrar» con extensiones (profesor; el alumno lee la suya)
/exams/{examId}/lastNum            n                           último número de orden asignado
/exams/{examId}/students/{uid}     { name, code, num, joinedAt }   num = número de orden (1, 2, 3…)
/exams/{examId}/presence/{uid}     { online, changedAt }       onDisconnect() lo pone a false
/exams/{examId}/events/{uid}/{clientId}  { type, ts, clientTs?, durationMs?, reason?, what? }
/exams/{examId}/submitted/{uid}    ts                          el alumno terminó (una sola vez)
/teachers/{uid}/exams/{examId}     { name, code, createdAt }
/teachers/{uid}/favorites          { 0: { name, url }, 1: … } | false   herramientas favoritas del profesor
/admins/{emailKey}                 true                        solo se edita desde consola o CLI
/allowedTeachers/{emailKey}        { email, addedAt, addedBy }  profesores autorizados (los gestiona el admin)
/accessRequests/{uid}              { email, name?, requestedAt } solicitudes pendientes
```

`emailKey` = correo en minúsculas con `.` → `,` (`emailKey()` en backend.js; las reglas hacen lo mismo con
`auth.token.email.toLowerCase().replace('.', ',')`).

- **Favoritas**: en el diálogo «Webs» del panel, casillas para añadir con un clic las herramientas de siempre; la ☆ de
  cada fila guarda o quita. Sin el nodo (`null`) se ofrecen fProperties y pSolver (`DEFAULT_FAVORITES`
  en tools-editor.js); la lista vacía se guarda como `false` para no volver a las de por defecto.
- `status`: `waiting → active → finished` (o `waiting → finished`). Nunca vuelve atrás.
- **En espera** (`waiting`) el profesor puede cambiar toda la configuración salvo `code` y `mode` («Datos generales» en el
  panel, `editExam()`): así se prepara en el despacho y se empieza en el aula. «Nuevo examen» pide solo el nombre y
  lo crea en espera (90 min, 3 s, sin herramientas); se prepara en el panel con «Datos generales», «Webs (n)»
  y «Cuestionario (n)»: una sola página para preparar y aplicar el examen. La lista de exámenes muestra el estado
  (lo lee de cada `meta`) y pone primero los que están en espera. Una vez empezado, la configuración es inmutable salvo
  `durationMin` y `tools`, que el profesor
  puede cambiar hasta que el examen esté `finished` («Cambiar duración» y «Cambiar webs» en el
  panel). El alumno recibe las herramientas nuevas al momento: las que siguen (misma URL) conservan su
  iframe y lo que tenga hecho; las quitadas desaparecen. Se le avisa con un aviso breve. Si el iframe
  quitado tenía el foco, durante 1 s no se cuenta como salida (`toolChangeAt` en alumno.js).
- **Fin automático**: agotada la duración (`startedAt + durationMin`) hay 2 min de cortesía (`GRACE_MS` en
  common.js; las reglas de eventos usan el mismo `120000`). Al terminar, el alumno deja de supervisar y
  el panel abierto finaliza el examen; las reglas rechazan eventos y entregas fuera de ese plazo.
- **Número de orden**: al unirse, el alumno escribe `lastNum = n` y su ficha con `num = n` en una sola
  actualización; las reglas exigen `n = lastNum anterior + 1`, así que dos alumnos a la vez no pueden
  coger el mismo número (el segundo reintenta, ver `joinExam`). Se muestra al alumno y en el panel y el CSV.
- `clientId` es la clave del evento y la regla exige `!data.exists()`: los reenvíos no duplican.
- `ts` = hora del servidor (`ServerValue.TIMESTAMP`, la regla exige `=== now`); `clientTs` = hora
  real del hecho corregida con `.info/serverTimeOffset` (puede llegar tarde si no había red).
- **La incidencia no se guarda**: se calcula al mostrar con `isInfraction()` (common.js): un
  `away_end` con `durationMs >= toleranceMs`, o un `page_leave`.
- `type` y `reason` son códigos independientes del idioma. `reason`: `hidden`, `blur`, `extension` (y, en
  exámenes antiguos del modo ventana, `window` y `tool:<nombre>`). Se traducen al mostrarlos.

## Preguntas propias (public/quiz.js)

Ejercicios cortos dentro de la app, sin depender de un LMS: pensados también como prueba de clase de
10 minutos al cerrar un bloque. Tres tipos: **numérica** (fórmula con tolerancia en %), **opción múltiple**
(orden de opciones distinto para cada alumno) y **rellenar huecos** (`[[agua; H2O]]` acepta cualquiera, separadas por punto y coma como las listas de variables porque la coma es decimal;
sin distinguir mayúsculas ni tildes; `[[= P*V/R]]` es un resultado numérico con la tolerancia de la
pregunta; cada hueco vale lo mismo). Con variables (`{P}` en el enunciado; rango o lista), cada alumno
recibe datos distintos: semilla `${examId}:${uid}:${i}` (FNV-1a + mulberry32), así el panel reproduce los
datos para corregir sin guardarlos. Con `meta.shuffle`, cada alumno ve las preguntas en otro orden
(`questionOrder()`, semilla `…:orden`); el alumno las numera por posición, el panel y el CSV por el orden del profesor.

- Las fórmulas se evalúan con un analizador propio (sin `eval`).
- Preguntas, clave y `shuffle` solo se cambian en espera. El alumno lee las preguntas desde que empieza
  el examen; la clave, nunca. Respuestas: las suyas, con el examen en marcha, sin haber entregado y en plazo
  (mismas condiciones que los eventos). Se guardan al escribir (`saveAnswer(examId, 'i' | 'i/hueco', v)`).
- La nota se calcula en el panel al finalizar (`gradeStudent()`): columna «Nota» y, en el CSV, respuesta,
  solución y puntos de cada pregunta. El alumno no ve ni la solución ni la nota.
- **Entregar cuestionario** (botón al final de la pestaña, confirmación dentro de la página): `quiz_submit` y
  `/quizSubmitted/{uid}` en una sola escritura (`submitQuiz()`); desde ahí las reglas rechazan sus respuestas, pero
  sigue en el examen, con las herramientas y supervisado. Antes de entregar se guarda lo pendiente. El panel lo
  muestra en la tarjeta y en la columna «Cuestionario entregado».
- **Hojas de revisión** (`review.js`, compartida con el alumno): en los resultados, «Revisión» en cada fila y «Hojas de revisión»
  para todos. Cada pregunta como la vio el alumno (sus datos, el orden de sus opciones, en qué posición la vio), su
  respuesta, la correcta y los puntos; «Imprimir o guardar en PDF» (CSS de impresión, una hoja por página). Borrar un
  examen con preguntas ya empezado avisa de que se borran las respuestas.
- **Nota al alumno** (`meta.showGrade`, casilla del diálogo «Cuestionario», desmarcada por defecto; solo en espera):
  el alumno no puede leer la clave, así que la nota la calcula el **panel** (`syncGrades()` en panel.js) en cuanto
  el alumno entrega el cuestionario o termina el examen, y guarda solo `{ score, total }` en `/grades/{uid}`. Las
  reglas: escribe el profesor, con la opción activa y el alumno ya entregado; lee cada alumno la suya. El alumno la
  ve bajo «Cuestionario entregado» y en la pantalla final. Si el panel no está abierto, se calcula al abrirlo.
- **Exportar e importar preguntas** (diálogo «Cuestionario»): fichero JSON `{ format: 'exam-monitor-quiz', version: 1,
  questions: [...] }` legible a mano, con la solución junto a cada pregunta y los huecos escritos como en el editor
  (`quizToFile()` / `quizFromFile()` en quiz.js). Exporta lo que se podría guardar. No lleva `shuffle` ni `showGrade`.
  Con la casilla de cada pregunta se eligen cuáles (ninguna marcada = todas). «Añadir a un fichero…» amplía uno existente
  sin repetir preguntas (`mergeQuizzes()`) y lo descarga con el mismo nombre: una página no puede modificar un fichero
  del disco en Safari ni Firefox. Al importar, una lista con casillas para elegir cuáles; las que ya están en el editor (mismo tipo y
  enunciado, `questionKey()`) salen sin marcar y, si se marcan, se pide confirmación; se añaden al final, el editor
  las comprueba y se guardan con «Guardar». **Los ficheros hacen de banco de preguntas** (uno por asignatura o bloque):
  no hay banco dentro de la app. El enlace de descarga va dentro del editor: con un `<dialog>` modal, Safari no
  descarga desde fuera de él.
- **Corrección al alumno** (`meta.showSolutions`, casilla del diálogo «Cuestionario», desmarcada; solo en espera): con el
  examen **finalizado**, las reglas dejan leer `/key` a los alumnos del examen; antes, nunca (ni tras entregar). En la
  pantalla final, «Ver la corrección» monta su hoja de revisión con `reviewHtml({ …, forStudent: true })` (le habla de
  tú). Para ejercicios de clase: si se repiten preguntas con otro grupo, las de opción múltiple y huecos de texto se
  habrían filtrado.
- «Duplicar examen» (panel, en cualquier estado): crea otro examen en espera con la misma configuración,
  herramientas, preguntas, `shuffle`, `showGrade` y `showSolutions`, y otro código (`duplicateExam()`). El panel se queda en el
  examen original (por si se quiere borrar) y ofrece «Abrir la copia». «Duplicar» y «Borrar» van aparte, como botones discretos.

## Permisos de profesor

- Cuentas de profesor: Google o correo y contraseña (`signin.js`). Las reglas aceptan los proveedores
  `google.com` y `password`, y todo lo que da permisos exige `email_verified`: una cuenta de contraseña
  no sirve hasta abrir el enlace de verificación (si no, cualquiera podría registrarse con el correo
  de un profesor autorizado). `be.isTeacher()` hace la misma comprobación en el cliente;
  `be.refreshUser()` relee la cuenta tras verificar (onAuthStateChanged no lo avisa) y pide un token nuevo.
- Los correos de Firebase Auth (verificación y contraseña) salen de **noreply@jfcoronel.org**: dominio personalizado
  en Firebase y, en Cloudflare (solo DNS), TXT `firebase=…`, SPF `include:_spf.firebasemail.com`, CNAME
  `firebase1`/`firebase2._domainkey` y `_dmarc` con `p=none`. Llegan a la bandeja de entrada en Outlook de la US.
- Con «una cuenta por correo» (opción por defecto de Firebase), quien entró con Google y luego intenta
  crear una cuenta de contraseña con el mismo correo recibe `email_in_use`.
- Crear exámenes exige estar en `/allowedTeachers` o en `/admins` (reglas de `codes`, `meta` y
  `teachers`). La aprobación es por cuenta y permanente: una sola solicitud, exámenes ilimitados,
  hasta que el admin la retire. Sin permiso se pueden seguir finalizando y borrando los exámenes propios.
- Flujo: el profesor sin permiso pulsa «Solicitar acceso» → el admin aprueba en `/admin/` → la página
  del profesor se desbloquea sola (`watchAccess`).
- Administrador en producción: jfcoroneltoro@gmail.com. Añadir otro:
  `npx firebase database:set "/admins/<correo con , en vez de .>" --data true`.
- En los emuladores, `scripts/seed-emulator.js` crea `admin@example.com` (admin) y
  `profesor@example.com` (autorizado); en la ventana de Google del emulador, «Add new account» y ese correo. Con correo y contraseña, el
  enlace de verificación sale en la terminal (o en `http://127.0.0.1:9099/emulator/v1/projects/demo-foco/oobCodes`).

## Eventos

Tipos: `exam_enter`, `away_start`, `away_end`, `fullscreen_exit`, `page_leave`, `disconnected`,
`reconnected`, `exam_submit`, `quiz_submit`, `foreign_element`. Solo se aceptan con el examen `active`, del propio alumno y si no ha terminado.

- `exam_submit`: botón «Terminar examen» de la barra (confirmación dentro de la página, no `confirm()`).
  Se escribe junto con `/submitted/{uid}` en una sola actualización; desde ahí las reglas rechazan
  cualquier otro evento de ese alumno. La supervisión se detiene *antes* de salir de pantalla completa.
  En el panel pasa a «Entregado HH:MM», al final de la lista, y no cuenta como sin conexión.

Situación de cada alumno en el panel (`summarize()` en panel.js; si coinciden, gana la primera): Entregado HH:MM ·
No entregó (examen cerrado sin «Terminar») · Sin conexión · Fuera Ns · incidencia (≥ tolerancia, rojo) ·
Fuera Ns (dentro de la tolerancia, ámbar) · En el examen · Sin empezar (unido, examen en marcha, sin `exam_enter`) ·
En la sala de espera. «Con incidencias» no es una situación sino un filtro sobre el historial.

El panel se repinta con cada evento y cada segundo si alguien está fuera, pero solo toca lo que cambia (`setText`,
`setHtml`, y `syncCards()`: una tarjeta fija por alumno, movida solo si cambia el orden), para no perder el foco del
teclado ni la posición del lector de pantalla.

Nombres repetidos (comparados con `normText()`: sin mayúsculas, tildes ni espacios de más): recuadro ámbar sobre las
tarjetas y una línea en cada una («Mismo nombre que el nº 3»). Puede ser un alumno unido dos veces o dos que se llaman
igual; solo se avisa.

Con el examen finalizado, el panel cambia contadores y tarjetas por una tabla de resultados (`results()` y `COLS` en
panel.js): tiempo en el examen (de `exam_enter` a la entrega o al cierre), tiempo fuera, % fuera, salidas, incidencias
(contando la salida que sigue abierta al cierre), salidas de pantalla completa y pérdidas de conexión. Se ordena por columnas y se exporta a CSV
(duraciones como h:mm:ss); el CSV con todos los eventos está en el desplegable de incidencias («Exportar registro completo (CSV)»).

- `disconnected`: lo escribe el **servidor** con `onDisconnect()`, armado por el alumno al empezar
  el examen y en cada reconexión. `reconnected` lo escribe el alumno al recuperar la conexión.
- `page_leave`: en `pagehide`, `sendBeacon` a la API REST de RTDB (`POST …/events/{uid}.json?auth=<idToken>`).
  El token se guarda en caché porque `sendBeacon` no puede esperar a `getIdToken()`.
- El alumno guarda en localStorage los eventos sin confirmar y los reenvía al recargar.
- **Recarga durante el examen**: al pulsar «Entrar» se guarda `enteredKey` en localStorage. Si recarga (o cierra y
  vuelve), la página va directa a la vista del examen y supervisa desde que carga; registra otro `exam_enter` (el
  `page_leave` ya quedó) y un diálogo ámbar «Has vuelto al examen» pide la pantalla completa (necesita su clic).

## Cómo funciona la detección (public/alumno/alumno.js)

Fuente de verdad: sondeo cada 500 ms de `document.visibilityState === 'visible' && document.hasFocus()`.
`blur`, `focus` y `visibilitychange` solo adelantan la comprobación.

Clave: `document.hasFocus()` sigue siendo `true` cuando el foco está dentro de un iframe de la
página, así que **usar la herramienta incrustada no cuenta como salir**. Esto se ha verificado en
Chromium; hay que verificarlo en Firefox y Safari.

Además, el foco tiene que estar en algo nuestro (`foreignFocus()`): `document.body`, un elemento
que cuelga de lo que trae el HTML o un iframe de herramienta creado por nosotros. Muchas extensiones
de IA (Sider, Monica…) meten su chat dentro de la página y escribir ahí no quita el foco a la página;
si `document.activeElement` es un elemento o iframe ajeno, cuenta como salida con motivo `extension`.
Las extensiones de panel lateral o ventana emergente (Claude, Gemini) ya se detectan como `blur`.

**Elementos ajenos** (`checkForeign()`, en cada sondeo): todo hijo de `<html>` o `<body>` que no venga en el HTML es de
una extensión (nuestro código solo cambia lo de dentro de `OWN_ROOTS`: los hijos de `<body>` marcados con `data-own` en el HTML;
no vale tomarlos al arrancar porque Sider mete `<chatgpt-sidebar>` antes de que se ejecute alumno.js). Cada uno se registra una vez
(`foreign_element`, con `what` = `<etiqueta#id.clase>`, máx. 10 por carga) aunque el alumno no escriba en él, y el
alumno ve un aviso breve. No cuentan scripts y estilos, ni gestores de contraseñas y traductores (`BENIGN`). En el
panel: ámbar (no es incidencia), una línea en la tarjeta, filtro «Requieren atención» y columna «Elementos ajenos».
En la sala de espera (`renderWaitExtensions()`) se le pide que desactive la extensión y recargue, sin registrar nada
(las reglas solo aceptan eventos con el examen en marcha). Las de panel lateral no se ven hasta que se usan.
Con `meta.blockExtensions` (casilla de «Datos generales», activada en los exámenes nuevos; solo en espera) el botón
«Entrar» queda desactivado mientras haya una. El alumno cuenta las que ve en `/extensions/{uid}` (o lo borra); el panel
lo muestra en su tarjeta y, al pulsarla, «Dejar entrar» escribe `/extAllowed/{uid}`. El bloqueo es del cliente: si la
desactiva, entra y la vuelve a activar, queda registrada igual. Duplicar copia la opción.

**Navegador automatizado**: si `navigator.webdriver` es `true` (Playwright, Selenium, agentes de IA que manejan el
navegador), se trata como un elemento ajeno más con la marca `WEBDRIVER` (`'[webdriver]'`, common.js; `extLabel()` la
traduce): aviso, bloqueo y registro. No lo ve si el agente se conecta a un Chrome normal abierto con depuración remota.
En los tests de navegador, ocultarlo (`Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false })`).
No se ve lo que una extensión meta dentro de los iframes de las herramientas.

El alumno ve en la barra su **tiempo fuera acumulado** («Fuera: 12 s»), también en el aviso al volver y en la
pantalla final, para que el profesor pueda poner normas como «más de 30 s fuera anula el problema». Se calcula
igual que en el panel (suma de `durationMs` de los `away_end` más la salida en curso) a partir de sus propios
eventos en el servidor (`watchMyEvents`; las reglas le dejan leer solo los suyos) y de su cola sin enviar, así
que sobrevive a recargas.

Al volver, el alumno **siempre** ve cuánto ha estado fuera: aviso breve que se cierra solo si no
llega a la tolerancia; diálogo rojo si es incidencia. Salir de pantalla completa
abre un diálogo ámbar cuyo botón la vuelve a pedir (necesita el clic del alumno). Si coinciden,
se muestra un solo diálogo con las dos cosas.

Las herramientas se cargan en iframes dentro de la página del examen, con pestañas internas, y
el examen se hace en pantalla completa. Cualquier salida es detectable. `meta.mode` vale siempre
`pestana` (las reglas no aceptan otro valor).

El modo `ventana` (herramientas con `window.open`) se quitó en la v0.5.1: la página del examen pierde
el foco al usarlas y no hay forma de saber a qué ventana fue el alumno, así que cada uso de la
herramienta contaba como salida. Volverá con la extensión de navegador (ver PLAN). Los motivos
`window` y `tool:<nombre>` de exámenes antiguos se siguen traduciendo.

fproperties.jfcoronel.org y psolver.jfcoronel.org se pueden incrustar (sin `X-Frame-Options` ni
CSP, comprobado el 27/09/2026). Para otras URLs, comprobar con `curl -I <url>`. ev.us.es (Blackboard
de la US) no se puede (`X-Frame-Options: SAMEORIGIN`, `frame-ancestors 'self'`), ni Moodle por defecto: el de la Universidad de Cádiz (campusvirtual.uca.es) tampoco
(`X-Frame-Options: SAMEORIGIN`, comprobado el 15/12/2026).

**Datos del alumno en la URL**: `{nombre}` (o `{name}`) y `{num}` en la URL de una herramienta se cambian por
el nombre y el número de orden de cada alumno (`toolUrlFor()` en common.js; acepta también `%7Bnombre%7D`). La
URL se guarda con las marcas; «Probar» usa un alumno de ejemplo. Pensado para formularios de Google con enlace
rellenado previamente (`…/viewform?embedded=true&usp=pp_url&entry.N={nombre}&entry.M={num}`): Google Forms se
deja incrustar sin iniciar sesión (si el formulario no recoge correos verificados, no limita a una respuesta ni restringe a los usuarios de una organización; «Publicar nota: más tarde» obliga a recoger el correo: «Entrada del encuestado»)
y «Orden de preguntas aleatorio» da un orden distinto a cada alumno, dentro de cada sección (comprobado el
14/12/2026: Nombre y Nº en una primera sección quedan siempre arriba). En el editor de herramientas, un enlace de
formulario se convierte solo (`googleFormUrl()`: `embedded=true`, solo los `entry.N`) y una línea dice si llegará
con los datos de cada alumno; los pasos para prepararlo están en la guía (`public/ayuda/`). El iframe de un formulario lleva `credentialless` (Chrome: sin la sesión de Google, no se
ve el correo del alumno) y `sandbox` sin `allow-popups` (`prepareFormFrame()`): «Ver puntuación» no abre otra
pestaña desde enlaces o `window.open` normales. Ojo: en la prueba automática del 14/12/2026, «Ver puntuación»
de Google **sí** abrió otra pestaña (sin averiguar cómo); por eso la ayuda pide «Publicar nota: más tarde»,
que quita el botón. El envío del formulario funciona con `credentialless` y `sandbox` (comprobado).

Desde la página no se sabe si un iframe está bloqueado (dispara `load` con la página de error y sus
cabeceras no se pueden leer): el profesor lo comprueba con «Probar» en el diálogo «Webs», que abre una
vista previa. Al alumno solo se le avisa, con «Reintentar», si la herramienta no carga en 20 s
(`TOOL_LOAD_MS` en alumno.js).

## Internacionalización

- El nombre de la app es **Exam Monitor** en todos los idiomas (`app.name`): no se traduce.
- Español (España, tú) e inglés. Cada texto visible pasa por `t('clave', params)` o por atributos
  `data-i18n` / `data-i18n-attr="placeholder:clave;aria-label:clave"` en el HTML.
- Plurales: valor `{ one, other }` y `params.count`. Interpolación con `{nombre}`.
- Al añadir una clave, añadirla en `es.js` **y** `en.js`; `npm test` falla si falta en alguno o si
  el código usa una clave inexistente.
- Al cambiar de idioma se emite `langchange` en `document`; cada página vuelve a pintar lo dinámico.
- Comentarios del código en español.

## Convenciones

- **Versión**: al publicar algo que se vaya a probar, subir la versión en `public/version.js`,
  `package.json` y la `CACHE` de `public/sw.js` (lo comprueba `test/version.test.js`). Semver: 0.x
  hasta la v1.0.
- Pie en todas las páginas (`mountFooter()`): © 2026 Juan F. Coronel · versión · jfcoronel.org. Se
  oculta durante el examen. Icono: `public/icons/icon.svg` (círculos concéntricos, elegido por el autor); los PNG se
  generan a partir del SVG.

- El cliente no es de confianza: toda validación que importe va en `database.rules.json`, con su
  test en `test/rules.test.js`. El cliente valida antes solo para dar mensajes claros.
- Toda cadena que venga del usuario se escapa con `esc()` antes de ir a `innerHTML`.
- Mensajes de error: dicen qué ha pasado y cómo arreglarlo, sin disculpas. `backend.js` lanza
  `BackendError` con un código; la interfaz muestra `t('err.<código>')`.
- Tras cambiar reglas, eventos o `backend.js`: `npm test` y `npm run smoke`, y ampliarlos.
- Chromium headless emula el foco en todas las páginas: en tests de navegador, sobrescribir
  `document.hasFocus`.

## Dirección visual

Hoja de examen cuadriculada: fondo con cuadrícula, tinta azul marino (`--ink`), azul bolígrafo
(`--pen`) como acento. Tipografía Atkinson Hyperlegible (legibilidad bajo presión).
El elemento memorable es el código en casillas, como en una hoja de respuestas.
Rojo solo para incidencias, ámbar para situaciones dudosas (sin conexión, fuera menos de la tolerancia).
Excepción: la barra superior del alumno durante el examen es roja (`--exam-bar`), a petición del autor,
para que destaque; a la izquierda, icono y herramientas; a la derecha, nº y nombre, «Terminar examen» y reloj.
