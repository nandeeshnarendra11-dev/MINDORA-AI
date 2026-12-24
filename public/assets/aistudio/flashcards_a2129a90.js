import { icon } from '../utils/icons.js';
import { escapeHtml, hydrateProgress, progressBar, $, $$ } from '../utils/dom.js';
import { SUBJECTS } from '../config.js';
import { subjectChip, subjectName, plural } from '../utils/format.js';
import { getAllCards, getCardProgress, setCardStatus, bumpSessions, logActivity } from '../data/store.js';
import { openCardModal } from '../components/card-modal.js';
import { on } from '../utils/events.js';

// Study session state lives outside mount() so it survives page switches.
let subject = 'all';
let session = null; // { cards, index, results, done }

function cardsFor(subjectId) {
  return getAllCards().filter((c) => subjectId === 'all' || c.subject === subjectId);
}

function startSession(onlyIds = null) {
  const cards = onlyIds ? cardsFor(subject).filter((c) => onlyIds.includes(c.id)) : cardsFor(subject);
  session = { cards, index: 0, results: {}, done: false };
}

export default {
  id: 'flashcards',
  title: 'Flashcards',
  skeleton: 'generic',

  mount(container) {
    let lastProgress = 0;

    container.innerHTML = `
      <header class="page-head">
        <div>
          <h1 class="page-title">Remember what you've read</h1>
          <p class="page-sub">Flip each card, then tell WEISS OS whether you knew it.</p>
        </div>
        <button type="button" class="btn btn--primary" id="createCard">${icon('plus', 18)}Create flashcard</button>
      </header>

      <div class="chips" role="group" aria-label="Filter by subject" id="deckFilters"></div>
      <section class="decks" id="decks" aria-label="Decks"></section>
      <section class="study glass" id="study" aria-label="Study session"></section>`;

    /* ------------------------------- Decks ------------------------------- */
    function renderFilters() {
      $('#deckFilters', container).innerHTML = [{ id: 'all', name: 'All subjects' }, ...SUBJECTS]
        .map((s) => `<button type="button" class="filter-chip" data-filter="${s.id}" aria-pressed="${subject === s.id}">${escapeHtml(s.name)}</button>`)
        .join('');
    }

    function renderDecks() {
      const progress = getCardProgress();
      const list = subject === 'all' ? SUBJECTS : SUBJECTS.filter((s) => s.id === subject);
      $('#decks', container).innerHTML = list
        .map((s) => {
          const cards = getAllCards().filter((c) => c.subject === s.id);
          const known = cards.filter((c) => progress[c.id] === 'known').length;
          const percent = cards.length ? (known / cards.length) * 100 : 0;
          return `
            <article class="deck glass lift subj-${s.id}">
              <div class="deck__top"><span class="deck__icon">${icon('layers', 20)}</span><span class="deck__count">${plural(cards.length, 'card')}</span></div>
              <h2 class="deck__title">${escapeHtml(s.name)}</h2>
              <p class="deck__meta">${known} of ${cards.length} marked as known</p>
              ${progressBar(percent, { label: `${s.name} deck mastery` })}
              <button type="button" class="btn btn--soft btn--sm" data-deck="${s.id}">Study this deck</button>
            </article>`;
        })
        .join('');
      hydrateProgress($('#decks', container));
    }

    /* ------------------------------- Study ------------------------------- */
    function renderStudy() {
      const box = $('#study', container);
      if (!session.cards.length) {
        box.innerHTML = `
          <div class="empty">
            <span class="empty__icon">${icon('layers', 28)}</span>
            <h2 class="empty__title">No cards in this deck yet</h2>
            <p class="muted">Create a flashcard to start studying.</p>
            <button type="button" class="btn btn--primary" data-action="create">${icon('plus', 18)}Create flashcard</button>
          </div>`;
        return;
      }

      const total = session.cards.length;
      const answered = Object.keys(session.results).length;
      const percent = (answered / total) * 100;

      if (session.done) {
        const known = Object.values(session.results).filter((r) => r === 'known').length;
        const missed = session.cards.filter((c) => session.results[c.id] === 'review');
        box.innerHTML = `
          <div class="summary">
            <span class="empty__icon empty__icon--success">${icon('trophy', 28)}</span>
            <h2 class="empty__title">Session complete</h2>
            <p class="muted">You knew ${known} of ${plural(total, 'card')}${missed.length ? ` and marked ${missed.length} to review again.` : '. Nice work.'}</p>
            ${progressBar(percent, { from: lastProgress, label: 'Session progress' })}
            <div class="summary__actions">
              ${missed.length ? `<button type="button" class="btn btn--primary" data-action="review-missed">${icon('retry', 18)}Review ${missed.length} missed</button>` : ''}
              <button type="button" class="btn btn--soft" data-action="restart">Restart deck</button>
            </div>
          </div>`;
        hydrateProgress(box);
        lastProgress = percent;
        return;
      }

      const card = session.cards[session.index];
      box.innerHTML = `
        <div class="study__top">
          <div>
            <p class="study__title">${escapeHtml(subjectName(card.subject))}: card ${session.index + 1} of ${total}</p>
            <p class="muted small" id="remaining">${plural(total - answered, 'card')} remaining</p>
          </div>
          <span class="study__percent">${Math.round(percent)}%</span>
        </div>
        ${progressBar(percent, { from: lastProgress, label: 'Session progress' })}

        <div class="flash-wrap">
          <button type="button" class="flashcard" id="flashcard" aria-label="Flip card. Question side is showing.">
            <span class="flashcard__inner">
              <span class="flashcard__face flashcard__front">
                ${subjectChip(card.subject)}
                <span class="flashcard__label">Question</span>
                <span class="flashcard__text">${escapeHtml(card.front)}</span>
                <span class="flashcard__hint">Click or press Space to flip</span>
              </span>
              <span class="flashcard__face flashcard__back">
                ${subjectChip(card.subject)}
                <span class="flashcard__label">Answer</span>
                <span class="flashcard__text">${escapeHtml(card.back)}</span>
                <span class="flashcard__hint">Click to flip back</span>
              </span>
            </span>
          </button>
        </div>

        <div class="study__controls">
          <button type="button" class="btn btn--ghost btn--icon" data-action="prev" aria-label="Previous card" ${session.index === 0 ? 'disabled' : ''}>${icon('chevronLeft', 20)}</button>
          <button type="button" class="btn btn--soft" data-action="review">${icon('retry', 18)}Review again</button>
          <button type="button" class="btn btn--primary" data-action="know">${icon('check', 18)}Know it</button>
          <button type="button" class="btn btn--ghost btn--icon" data-action="next" aria-label="Next card" ${session.index === total - 1 ? 'disabled' : ''}>${icon('chevronRight', 20)}</button>
        </div>`;
      hydrateProgress(box);
      lastProgress = percent;
    }

    function flip() {
      const el = $('#flashcard', container);
      if (!el) return;
      const flipped = el.classList.toggle('is-flipped');
      el.setAttribute('aria-label', flipped ? 'Flip card. Answer side is showing.' : 'Flip card. Question side is showing.');
    }

    function mark(status) {
      const card = session.cards[session.index];
      session.results[card.id] = status;
      setCardStatus(card.id, status); // emits data:changed -> decks re-render
      if (session.index < session.cards.length - 1) {
        session.index += 1;
      } else {
        session.done = true;
        bumpSessions();
        logActivity('flashcards', `Reviewed ${plural(session.cards.length, 'flashcard')}`);
      }
      renderStudy();
    }

    function go(delta) {
      const next = session.index + delta;
      if (next < 0 || next >= session.cards.length) return;
      session.index = next;
      renderStudy();
    }

    /* ------------------------------- Events ------------------------------ */
    $('#createCard', container).addEventListener('click', () => openCardModal({ subject: subject === 'all' ? 'dbms' : subject }));

    container.addEventListener('click', (event) => {
      const filter = event.target.closest('[data-filter]');
      if (filter) {
        subject = filter.dataset.filter;
        startSession();
        lastProgress = 0;
        renderFilters();
        renderDecks();
        renderStudy();
        return;
      }
      const deck = event.target.closest('[data-deck]');
      if (deck) {
        subject = deck.dataset.deck;
        startSession();
        lastProgress = 0;
        renderFilters();
        renderDecks();
        renderStudy();
        $('#study', container).scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
      if (event.target.closest('#flashcard')) return flip();

      const action = event.target.closest('[data-action]')?.dataset.action;
      if (action === 'know') mark('known');
      if (action === 'review') mark('review');
      if (action === 'prev') go(-1);
      if (action === 'next') go(1);
      if (action === 'create') openCardModal({ subject: subject === 'all' ? 'dbms' : subject });
      if (action === 'restart') {
        startSession();
        lastProgress = 0;
        renderStudy();
      }
      if (action === 'review-missed') {
        const ids = session.cards.filter((c) => session.results[c.id] === 'review').map((c) => c.id);
        startSession(ids);
        lastProgress = 0;
        renderStudy();
      }
    });

    const onKeyDown = (event) => {
      if (document.body.classList.contains('has-modal')) return;
      if (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A'].includes(event.target.tagName)) {
        // Arrow keys still work when a button has focus.
        if (event.target.tagName !== 'BUTTON') return;
        if (event.key === ' ' || event.key === 'Enter') return;
      }
      if (!session || session.done) return;
      if (event.key === 'ArrowLeft') go(-1);
      if (event.key === 'ArrowRight') go(1);
      if (event.key === ' ' && event.target === document.body) {
        event.preventDefault();
        flip();
      }
    };
    document.addEventListener('keydown', onKeyDown);

    // New cards created while studying: keep progress and add them to the session.
    const offData = on('data:changed', () => {
      renderDecks();
      const fresh = cardsFor(subject);
      if (session && !session.done && fresh.length !== session.cards.length) {
        const hadCards = session.cards.length > 0;
        session.cards = fresh;
        if (!hadCards || session.cards.length === 0) session.index = 0;
        renderStudy();
      }
    });

    if (!session) startSession();
    renderFilters();
    renderDecks();
    renderStudy();

    return () => {
      document.removeEventListener('keydown', onKeyDown);
      offData();
    };
  },
};
