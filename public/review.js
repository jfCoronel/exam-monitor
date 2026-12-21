// Hoja de revisión de un alumno: cada pregunta como la vio (sus datos, el orden de sus opciones),
// su respuesta, la correcta y los puntos. Para atender una revisión del examen o archivarla en PDF (panel),
// y para que el alumno vea su corrección con el examen finalizado (meta.showSolutions).
// Todo se reconstruye con quiz.js a partir de las preguntas, la clave y las respuestas guardadas.
import { esc, fmtTime, fmtDateTime, fmtNum } from './common.js';
import { t } from './i18n/index.js';
import { variantOf, fillText, gapParts, questionOrder, roundSig } from './quiz.js';

const num = (v) => (typeof v === 'number' ? fmtNum(roundSig(v, 6)) : String(v ?? ''));
const mark = (ok) => `<span class="rv-mark ${ok ? 'ok' : 'bad'}">${ok ? '✓' : '✗'}</span>`;
const empty = () => `<em class="muted">${esc(t('rv.noAnswer'))}</em>`;

/**
 * HTML de la hoja. exam: meta; quiz: { questions, key }; student: { id, name, num };
 * answers: respuestas del alumno; grade: resultado de gradeStudent; times: { submittedAt?, quizSubmittedAt? }.
 * forStudent: la lee el propio alumno (al finalizar, con meta.showSolutions): le habla de tú.
 */
export function reviewHtml({ exam, quiz, student, answers, grade, times = {}, forStudent = false }) {
  const tt = (k, p) => t(forStudent && ['rv.chosen', 'rv.data', 'rv.submitted', 'rv.seenAs'].includes(k) ? `${k}You` : k, p);
  const { questions, key } = quiz;
  const order = questionOrder(questions.length, exam.id, student.id, !!exam.shuffle);
  const head = `<header class="rv-head">
    <p class="muted small">${esc(exam.name)}${exam.startedAt ? ` · ${esc(fmtDateTime(exam.startedAt))}` : ''}</p>
    <h2>${student.num ? `${esc(t('rv.num', { num: student.num }))} · ` : ''}${esc(student.name)}</h2>
    <p><strong>${esc(t('rv.grade', { score: fmtNum(roundSig(grade.score, 4)), total: fmtNum(roundSig(grade.total, 4)) }))}</strong>
      ${times.quizSubmittedAt ? ` · ${esc(t('rv.quizSubmitted', { time: fmtTime(times.quizSubmittedAt) }))}` : ''}
      ${times.submittedAt ? ` · ${esc(tt('rv.submitted', { time: fmtTime(times.submittedAt) }))}` : ''}</p>
  </header>`;

  const items = questions.map((q, i) => {
    const k = key?.[i] || {};
    const it = grade.items[i];
    const { values, order: optOrder } = variantOf(q, exam.id, student.id, i);
    const para = (s) => esc(fillText(s, values, fmtNum)).replace(/\n/g, '<br>');
    const vars = Object.entries(values);
    const pos = order.indexOf(i) + 1;
    let body;
    if (q.type === 'mc') {
      body = `<p>${para(q.text)}</p><ul class="rv-options">${optOrder.map((o) => {
        const chosen = answers?.[i] === o, correct = k.correct === o;
        return `<li class="${chosen ? 'chosen' : ''}">${chosen ? '●' : '○'} ${esc(q.options[o])}
          ${chosen ? `<span class="small muted">${esc(tt('rv.chosen'))}</span>` : ''}
          ${correct ? `<span class="rv-mark ok">${esc(t('rv.correctOption'))}</span>` : ''}</li>`;
      }).join('')}</ul>${answers?.[i] == null ? `<p>${empty()}</p>` : ''}`;
    } else if (q.type === 'gap') {
      let n = 0;
      const text = gapParts(q.text).map((p) => {
        if (p.text != null) return para(p.text);
        const j = p.gap; n += 1;
        const g = k.gaps?.[j] || {};
        const sol = g.formula != null ? num(it.expected?.[j]) : (g.answers || []).join(' / ');
        const given = answers?.[i]?.[j];
        return `<span class="rv-gap">[${n}: ${given != null && given !== '' ? esc(given) : '—'} ${mark(it.gapsOk?.[j])}
          <span class="small muted">${esc(t('rv.solution'))}: ${esc(sol)}</span>]</span>`;
      }).join('');
      body = `<p>${text}</p>`;
    } else {
      const unit = q.unit ? ` ${esc(q.unit)}` : '';
      body = `<p>${para(q.text)}</p>
        <p>${esc(t('rv.answer'))}: ${answers?.[i] != null ? `${esc(num(answers[i]))}${unit}` : empty()} ${answers?.[i] != null ? mark(it.correct) : ''}
          · ${esc(t('rv.solution'))}: ${esc(num(it.expected))}${unit} <span class="small muted">(±${esc(fmtNum(k.tol ?? 0))} %)</span></p>`;
    }
    return `<section class="rv-q">
      <h3>${esc(t('quiz.title', { n: i + 1 }))}
        ${exam.shuffle ? `<span class="small muted">${esc(tt('rv.seenAs', { n: pos }))}</span>` : ''}
        <span class="rv-points">${esc(t('rv.points', { got: fmtNum(roundSig(it.points, 4)), max: fmtNum(q.points || 0) }))}</span></h3>
      ${vars.length ? `<p class="small muted">${esc(tt('rv.data'))}: ${esc(vars.map(([n, v]) => `${n} = ${fmtNum(v)}`).join(' · '))}</p>` : ''}
      ${body}
    </section>`;
  }).join('');
  return `<article class="rv-sheet">${head}${items}</article>`;
}
