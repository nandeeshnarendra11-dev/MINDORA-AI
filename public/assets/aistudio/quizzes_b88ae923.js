import { icon } from '../utils/icons.js';
import { escapeHtml, hydrateProgress, progressBar, $ } from '../utils/dom.js';
import { subjectChip } from '../utils/format.js';
import { QUIZZES } from '../data/demo-data.js';
import { getQuizBest, setQuizBest, bumpSessions, logActivity, getGeneratedQuizzes, removeGeneratedQuiz } from '../data/store.js';
import { ui } from '../utils/events.js';
import { toast } from '../components/toast.js';
import { confirmModal } from '../components/modal.js';

const LETTERS = ['A', 'B', 'C', 'D'];

function shuffle(list) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// A mixed quiz picks 2 random questions from every subject.
function buildMixedQuiz() {
  return {
    id: 'quiz-mixed',
    subject: 'all',
    title: 'Mixed revision',
    minutes: 5,
    questions: shuffle(QUIZZES.flatMap((quiz) => shuffle(quiz.questions).slice(0, 2).map((q) => ({ ...q, subject: quiz.subject })))),
  };
}

function generatedCard(quiz, best) {
  const title = escapeHtml(quiz.title);
  return `
    <article class="quiz-card glass lift">
      <div class="quiz-card__top">
        ${subjectChip(quiz.subject)}
        ${best ? `<span class="badge badge--score">${icon('trophy', 14)}Best ${best.score}/${best.total}</span>` : '<span class="badge">Not attempted</span>'}
      </div>
      <h3 class="quiz-card__title">${title}</h3>
      <p class="muted small"><span class="badge badge--demo">Auto-generated</span> ${quiz.questions.length} questions &middot; about ${quiz.minutes} min</p>
      <div class="quiz-card__actions">
        <button type="button" class="btn btn--primary" data-start="${escapeHtml(quiz.id)}">${icon('quiz', 18)}Start quiz</button>
        <button type="button" class="btn btn--icon btn--ghost btn--danger-ghost" data-delete-quiz="${escapeHtml(quiz.docId)}" aria-label="Delete the quiz made from ${title}">${icon('trash', 18)}</button>
      </div>
    </article>`;
}

// Current run: { quiz, index, answers: [] } or null when on the quiz list.
let run = null;
let showResults = false;

export default {
  id: 'quizzes',
  title: 'Quiz Center',
  skeleton: 'generic',

  mount(container) {
    let lastProgress = 0;

    /* ------------------------------- List -------------------------------- */
    function renderList() {
      const best = getQuizBest();
      const all = [...QUIZZES, { id: 'quiz-mixed', subject: 'all', title: 'Mixed revision', minutes: 5, questions: new Array(8) }];
      const generated = Object.values(getGeneratedQuizzes()).sort((a, b) => b.createdAt - a.createdAt);
      container.innerHTML = `
        <header class="page-head">
          <div>
            <h1 class="page-title">Test what you know</h1>
            <p class="page-sub">Short multiple-choice quizzes. Your best score is saved in this browser.</p>
          </div>
        </header>

        <section class="stack" aria-labelledby="genTitle">
          <div>
            <h2 class="card-title" id="genTitle">From your PDFs</h2>
            <p class="muted small">Questions are written automatically from the text of the PDFs you upload, and every answer cites its page. This uses simple text rules, not AI, so skim the questions for mistakes.</p>
          </div>
          ${
            generated.length
              ? `<div class="grid grid--cards">${generated.map((quiz) => generatedCard(quiz, best[quiz.id])).join('')}</div>`
              : `<div class="empty glass">
                   <span class="empty__icon">${icon('upload', 28)}</span>
                   <h3 class="empty__title">Make a quiz from your own PDF</h3>
                   <p class="muted">Upload a PDF in the Knowledge Library. WEISS OS reads it in your browser and builds a quiz from its own sentences.</p>
                   <a class="btn btn--primary" href="#/library" data-focus-upload>${icon('upload', 18)}Upload a PDF</a>
                 </div>`
          }
        </section>

        <section class="stack" aria-labelledby="sampleTitle">
          <h2 class="card-title" id="sampleTitle">Sample quizzes</h2>
        <div class="grid grid--cards" aria-label="Sample quizzes">
          ${all
            .map((quiz) => {
              const b = best[quiz.id];
              return `
              <article class="quiz-card glass lift">
                <div class="quiz-card__top">
                  ${quiz.subject === 'all' ? '<span class="chip">All subjects</span>' : subjectChip(quiz.subject)}
                  ${b ? `<span class="badge badge--score">${icon('trophy', 14)}Best ${b.score}/${b.total}</span>` : '<span class="badge">Not attempted</span>'}
                </div>
                <h2 class="quiz-card__title">${escapeHtml(quiz.title)}</h2>
                <p class="muted small">${quiz.questions.length} questions &middot; about ${quiz.minutes} min</p>
                <button type="button" class="btn btn--primary" data-start="${quiz.id}">${icon('quiz', 18)}Start quiz</button>
              </article>`;
            })
            .join('')}
        </div>
        </section>`;
    }

    /* ------------------------------ Question ----------------------------- */
    function renderQuestion() {
      const { quiz, index, answers } = run;
      const q = quiz.questions[index];
      const total = quiz.questions.length;
      const percent = (index / total) * 100;
      const chosen = answers[index];
      const last = index === total - 1;

      container.innerHTML = `
        <section class="quiz glass" aria-labelledby="quizQ">
          <div class="quiz__head">
            <button type="button" class="btn btn--ghost btn--sm" data-action="exit">${icon('x', 16)}Exit quiz</button>
            <p class="quiz__count">Question ${index + 1} of ${total}${quiz.generated ? ' <span class="badge badge--demo">Auto-generated from your PDF</span>' : ''}</p>
          </div>
          ${progressBar(percent, { from: lastProgress, label: 'Quiz progress' })}
          <h2 class="quiz__q" id="quizQ">${escapeHtml(q.question)}</h2>
          <div class="options" role="radiogroup" aria-labelledby="quizQ">
            ${q.options
              .map(
                (opt, i) => `
              <button type="button" class="option ${chosen === i ? 'is-selected' : ''}" role="radio" aria-checked="${chosen === i}" data-option="${i}">
                <span class="option__key">${LETTERS[i]}</span><span class="option__text">${escapeHtml(opt)}</span>
              </button>`,
              )
              .join('')}
          </div>
          <div class="quiz__foot">
            <button type="button" class="btn btn--ghost" data-action="prev" ${index === 0 ? 'disabled' : ''}>${icon('chevronLeft', 18)}Previous</button>
            <button type="button" class="btn btn--primary" data-action="next" ${chosen === undefined ? 'disabled' : ''}>${last ? 'Finish quiz' : 'Next question'}${last ? '' : icon('chevronRight', 18)}</button>
          </div>
        </section>`;
      hydrateProgress(container);
      lastProgress = percent;
    }

    /* ------------------------------- Results ----------------------------- */
    function renderResults() {
      const { quiz, answers } = run;
      const total = quiz.questions.length;
      const score = quiz.questions.filter((q, i) => answers[i] === q.answer).length;
      const percent = Math.round((score / total) * 100);
      const message = percent === 100 ? 'Perfect score.' : percent >= 70 ? 'Strong result. A quick review will lock it in.' : percent >= 40 ? 'Good start. Check the explanations below.' : 'Keep going. Review the answers below and try again.';

      container.innerHTML = `
        <section class="quiz glass results" aria-labelledby="resTitle">
          <div class="results__top">
            <div class="ring" role="img" aria-label="Score ${score} out of ${total}">
              <svg viewBox="0 0 120 120"><circle class="ring__track" cx="60" cy="60" r="52"/><circle class="ring__bar" cx="60" cy="60" r="52" data-ring="${percent}"/></svg>
              <p class="ring__label"><strong>${score}/${total}</strong><span>${percent}%</span></p>
            </div>
            <div>
              <h2 class="results__title" id="resTitle">${escapeHtml(quiz.title)}: finished</h2>
              <p class="muted">${message}</p>
              <div class="results__actions">
                <button type="button" class="btn btn--primary" data-action="retry">${icon('retry', 18)}Retry quiz</button>
                <button type="button" class="btn btn--soft" data-action="exit">Back to quizzes</button>
              </div>
            </div>
          </div>
          <ol class="review">
            ${quiz.questions
              .map((q, i) => {
                const right = answers[i] === q.answer;
                return `
                <li class="review__item ${right ? 'is-right' : 'is-wrong'}">
                  <span class="review__icon">${icon(right ? 'check' : 'x', 16)}</span>
                  <div>
                    <p class="review__q">${escapeHtml(q.question)}</p>
                    <p class="review__a">${right ? 'Your answer: ' : 'You chose '}<strong>${escapeHtml(q.options[answers[i]] ?? 'No answer')}</strong>${right ? '' : `. Correct answer: <strong>${escapeHtml(q.options[q.answer])}</strong>`}</p>
                    <p class="muted small">${escapeHtml(q.explain)}</p>
                  </div>
                </li>`;
              })
              .join('')}
          </ol>
        </section>`;
      hydrateProgress(container);
    }

    function finish() {
      const { quiz, answers } = run;
      const total = quiz.questions.length;
      const score = quiz.questions.filter((q, i) => answers[i] === q.answer).length;
      setQuizBest(quiz.id, score, total);
      bumpSessions();
      logActivity('quiz', `Scored ${score}/${total} in ${quiz.title}`);
      showResults = true;
      renderResults();
    }

    function start(id) {
      const quiz = id === 'quiz-mixed' ? buildMixedQuiz() : QUIZZES.find((q) => q.id === id) ?? Object.values(getGeneratedQuizzes()).find((q) => q.id === id);
      if (!quiz) {
        toast('That quiz no longer exists', { type: 'info' });
        renderList();
        return;
      }
      run = { quiz, index: 0, answers: [] };
      showResults = false;
      lastProgress = 0;
      renderQuestion();
    }

    function render() {
      if (!run) renderList();
      else if (showResults) renderResults();
      else renderQuestion();
    }

    /* ------------------------------- Events ------------------------------ */
    container.addEventListener('click', (event) => {
      if (event.target.closest('[data-focus-upload]')) ui.focusUpload = true;

      const deleteBtn = event.target.closest('[data-delete-quiz]');
      if (deleteBtn) {
        confirmModal({ title: 'Delete this quiz?', message: 'The generated questions will be removed. Your PDF stays in the library, and you can make a new quiz from it.', confirmLabel: 'Delete', danger: true }).then((ok) => {
          if (!ok) return;
          removeGeneratedQuiz(deleteBtn.dataset.deleteQuiz);
          toast('Quiz deleted');
          renderList();
        });
        return;
      }

      const startBtn = event.target.closest('[data-start]');
      if (startBtn) return start(startBtn.dataset.start);

      const option = event.target.closest('[data-option]');
      if (option && run) {
        run.answers[run.index] = Number(option.dataset.option);
        container.querySelectorAll('.option').forEach((el) => {
          const on = el === option;
          el.classList.toggle('is-selected', on);
          el.setAttribute('aria-checked', String(on));
        });
        $('[data-action="next"]', container).disabled = false;
        return;
      }

      const action = event.target.closest('[data-action]')?.dataset.action;
      if (!action || !run) return;
      if (action === 'exit') {
        run = null;
        showResults = false;
        renderList();
      }
      if (action === 'prev' && run.index > 0) {
        run.index -= 1;
        renderQuestion();
      }
      if (action === 'next') {
        if (run.index < run.quiz.questions.length - 1) {
          run.index += 1;
          renderQuestion();
        } else {
          finish();
        }
      }
      if (action === 'retry') start(run.quiz.id);
    });

    if (ui.startQuiz) {
      const id = ui.startQuiz;
      ui.startQuiz = null;
      start(id);
    } else {
      render();
    }
  },
};
