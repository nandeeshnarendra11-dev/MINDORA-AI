import { icon } from '../utils/icons.js';
import { escapeHtml, hydrateProgress, progressBar, $ } from '../utils/dom.js';
import { renderMathHtml } from '../utils/math.js';
import { subjectChip, subjectName, plural, normalizeTags } from '../utils/format.js';
import {
  getAllCards,
  getCardProgress,
  setCardStatus,
  addCards,
  deleteCard,
  deleteDeck,
  getDocuments,
  getActiveNotebookId,
  addDocument,
  updateDocument,
  bumpSessions,
  logActivity,
} from '../data/store.js';
import { openCardModal } from '../components/card-modal.js';
import { openModal, confirmModal } from '../components/modal.js';
import { toast } from '../components/toast.js';
import { registerLocalFile, getLocalFile } from '../components/doc-viewer.js';
import { api } from '../services/api.js';
import { getText } from '../services/text-index.js';
import { validateFile } from '../services/uploader.js';
import { on } from '../utils/events.js';

let subject = 'all';
let session = null;

const stripPdf = (name) => String(name || '').replace(/\.pdf$/i, '').trim();
const deckKeyOf = (card) => (card.subject && String(card.subject).trim() ? String(card.subject).trim() : '__general__');
const deckLabelOf = (key) => (key === '__general__' ? 'General & Notes' : subjectName(key));

function getDecksList() {
  const seen = new Map();
  for (const card of getAllCards()) {
    const key = deckKeyOf(card);
    if (!seen.has(key)) seen.set(key, { id: key, name: deckLabelOf(key) });
  }
  return [...seen.values()];
}

function cardsFor(subjectId) {
  return getAllCards().filter((c) => subjectId === 'all' || deckKeyOf(c) === subjectId);
}

function startSession(onlyIds = null) {
  const cards = onlyIds ? cardsFor(subject).filter((c) => onlyIds.includes(c.id)) : cardsFor(subject);
  session = { cards, index: 0, results: {}, done: false };
}

function openGenerateCardsModal({ onGenerated } = {}) {
  const docs = getDocuments().filter((d) => d.source === 'local' || (d.tags && d.tags.length));
  const localDocs = getDocuments().filter((d) => d.source === 'local');

  openModal({
    title: 'Generate flashcards from PDF',
    size: 'md',
    body: `
      <form class="form" id="genCardsForm" novalidate>
        <div class="field">
          <label for="fcPdfInput">Upload a new PDF</label>
          <div class="fc-pdf-picker">
            <input type="file" id="fcPdfInput" accept=".pdf,application/pdf" hidden />
            <button type="button" class="btn btn--soft btn--sm" id="fcPdfChooseBtn">${icon('upload', 16)}Choose PDF file</button>
            <span class="muted small fc-pdf-name" id="fcPdfName">No file selected</span>
            <button type="button" class="link-btn" id="fcPdfClearBtn" hidden>Clear</button>
          </div>
          <p class="field__hint">MINDORA AI extracts pages locally in your browser and builds a deck named after your PDF.</p>
        </div>

        <div class="field">
          <label for="fcExistingDoc">Or pick an existing library PDF <span class="muted">(optional)</span></label>
          <select class="select" id="fcExistingDoc" name="docId">
            <option value="">— Select an uploaded PDF —</option>
            ${localDocs
              .map((d) => `<option value="${escapeHtml(d.id)}">${escapeHtml(d.title)} (Uploaded PDF)</option>`)
              .join('')}
            ${docs
              .filter((d) => d.source !== 'local')
              .map((d) => `<option value="${escapeHtml(d.id)}">${escapeHtml(d.title)}</option>`)
              .join('')}
          </select>
        </div>

        <div class="field">
          <label for="fcCustomTopic">Deck title or custom topic <span class="muted">(optional)</span></label>
          <input class="input" id="fcCustomTopic" name="topic" maxlength="80" placeholder="Leave blank to name deck after your PDF, or type any topic" />
          <p class="field__error" id="fcGenError" hidden></p>
        </div>
      </form>`,
    footer: `
      <button type="button" class="btn btn--ghost" data-close>Cancel</button>
      <button type="submit" form="genCardsForm" class="btn btn--primary" id="fcGenSubmit">${icon('sparkles', 16)}Generate flashcards</button>`,
    onMount: (el, modal) => {
      const form = $('#genCardsForm', el);
      const fileInput = $('#fcPdfInput', el);
      const chooseBtn = $('#fcPdfChooseBtn', el);
      const fileNameEl = $('#fcPdfName', el);
      const clearBtn = $('#fcPdfClearBtn', el);
      const docSelect = $('#fcExistingDoc', el);
      const topicInput = $('#fcCustomTopic', el);
      const errEl = $('#fcGenError', el);
      const submitBtn = $('#fcGenSubmit', el);

      let chosenFile = null;

      const setError = (msg) => {
        errEl.textContent = msg;
        errEl.hidden = !msg;
      };

      chooseBtn.addEventListener('click', () => fileInput.click());

      fileInput.addEventListener('change', () => {
        const f = fileInput.files?.[0] || null;
        if (!f) return;
        const problem = validateFile(f);
        if (problem) {
          setError(problem);
          fileInput.value = '';
          return;
        }
        chosenFile = f;
        fileNameEl.textContent = f.name;
        clearBtn.hidden = false;
        docSelect.value = '';
        if (!topicInput.value.trim()) topicInput.placeholder = `Will name deck "${stripPdf(f.name)}"`;
        setError('');
      });

      clearBtn.addEventListener('click', () => {
        chosenFile = null;
        fileInput.value = '';
        fileNameEl.textContent = 'No file selected';
        clearBtn.hidden = true;
        topicInput.placeholder = 'Leave blank to name deck after your PDF, or type any topic';
      });

      docSelect.addEventListener('change', () => {
        if (docSelect.value) {
          chosenFile = null;
          fileInput.value = '';
          fileNameEl.textContent = 'No file selected';
          clearBtn.hidden = true;
          setError('');
        }
      });

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const selectedDocId = docSelect.value;
        const customTopic = topicInput.value.trim();

        if (!chosenFile && !selectedDocId && !customTopic) {
          setError('Choose a PDF file, pick an uploaded PDF, or enter a topic.');
          return;
        }
        setError('');

        submitBtn.disabled = true;
        submitBtn.innerHTML = `${icon('retry', 16)}Generating flashcards...`;

        try {
          let deckName = customTopic;
          let entryTitle = customTopic || 'Study Notes';
          let docId = null;
          let pages = null;
          let tags = [];

          if (chosenFile) {
            submitBtn.innerHTML = `${icon('retry', 16)}Reading PDF (with OCR)...`;
            const uploadedDoc = await api.uploadDocument(chosenFile, { subject: null, tags: [] });
            registerLocalFile(uploadedDoc.id, chosenFile);
            addDocument(uploadedDoc, { notebookId: getActiveNotebookId() });

            const extracted = await api.extractPdfWithOcr(uploadedDoc, chosenFile);
            pages = extracted.pages;

            let detectedTags = [];
            try {
              detectedTags = await api.detectTopics({ docTitle: uploadedDoc.title, pages });
            } catch {
              /* optional */
            }
            tags = normalizeTags(detectedTags, 8);
            updateDocument(uploadedDoc.id, {
              pages: extracted.numPages,
              tags,
              suggestedTags: tags,
            });

            docId = uploadedDoc.id;
            entryTitle = uploadedDoc.title;
            if (!deckName) deckName = stripPdf(uploadedDoc.title) || 'Uploaded PDF';
          } else if (selectedDocId) {
            const doc = getDocuments().find((d) => d.id === selectedDocId);
            if (!doc) throw new Error('Selected document could not be found.');
            docId = doc.id;
            entryTitle = doc.title;
            tags = doc.tags || [];
            if (!deckName) deckName = stripPdf(doc.title) || 'PDF Notes';

            const localFile = getLocalFile(doc.id);
            pages = localFile ? await api.ensureDocumentText(doc, localFile) : await getText(doc.id);
            if (pages?.length && (!doc.pages || doc.pages !== pages.length)) {
              updateDocument(doc.id, { pages: pages.length });
            }
          }

          submitBtn.innerHTML = `${icon('retry', 16)}Creating flashcards with AI...`;
          const entries = [
            pages && pages.length
              ? { title: entryTitle, tags, pages }
              : { title: entryTitle, subject: deckName, tags },
          ];
          const res = await api.generateStudio({ type: 'flashcards', title: deckName, entries });
          const existing = new Set(getAllCards().map((c) => c.front.toLowerCase()));
          const fresh = (Array.isArray(res.cards) ? res.cards : [])
            .map((c) => ({
              subject: deckName,
              docId,
              front: String(c.front || '').trim(),
              back: String(c.back || '').trim(),
            }))
            .filter((c) => c.front && c.back && !existing.has(c.front.toLowerCase()));

          if (!fresh.length) {
            throw new Error('Could not generate new unique flashcards from this source.');
          }

          addCards(fresh);
          logActivity('flashcards', `Generated ${fresh.length} flashcards for "${deckName}"`);
          toast(`Created ${plural(fresh.length, 'flashcard')} in "${deckName}"`);
          modal.close();
          if (onGenerated) onGenerated(deckName);
        } catch (err) {
          setError(err.message || 'Could not generate flashcards.');
          toast(err.message || 'Could not generate flashcards', { type: 'error' });
          submitBtn.disabled = false;
          submitBtn.innerHTML = `${icon('sparkles', 16)}Generate flashcards`;
        }
      });
    },
  });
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
          <p class="page-sub">Generate flashcards directly from your uploaded PDFs or create custom cards on any topic.</p>
        </div>
        <div class="page-head__actions">
          <button type="button" class="btn btn--primary" id="generatePdfCardsBtn">${icon('sparkles', 18)}Generate from PDF</button>
          <button type="button" class="btn btn--soft" id="createCard">${icon('plus', 18)}Create flashcard</button>
        </div>
      </header>

      <div class="chips" role="group" aria-label="Filter by deck" id="deckFilters"></div>
      <section class="decks" id="decks" aria-label="Decks"></section>
      <section class="study glass" id="study" aria-label="Study session"></section>`;

    function renderFilters() {
      const decks = getDecksList();
      if (!decks.length) {
        subject = 'all';
        $('#deckFilters', container).innerHTML = '';
        return;
      }
      if (subject !== 'all' && !decks.some((d) => d.id === subject)) subject = 'all';
      const items = [{ id: 'all', name: 'All decks' }, ...decks];
      $('#deckFilters', container).innerHTML = items
        .map((s) => `<button type="button" class="filter-chip" data-filter="${escapeHtml(s.id)}" aria-pressed="${subject === s.id}">${escapeHtml(s.name)}</button>`)
        .join('');
    }

    function renderDecks() {
      const progress = getCardProgress();
      const allDecks = getDecksList();
      const decksEl = $('#decks', container);
      if (!allDecks.length) {
        decksEl.innerHTML = '';
        decksEl.hidden = true;
        return;
      }
      decksEl.hidden = false;
      const list = subject === 'all' ? allDecks : allDecks.filter((s) => s.id === subject);
      decksEl.innerHTML = list
        .map((s) => {
          const cards = getAllCards().filter((c) => deckKeyOf(c) === s.id);
          const known = cards.filter((c) => progress[c.id] === 'known').length;
          const percent = cards.length ? (known / cards.length) * 100 : 0;
          return `
            <article class="deck glass lift">
              <div class="deck__top">
                <span class="deck__icon deck__icon--universal">${icon('layers', 20)}</span>
                <div class="deck__top-right">
                  <span class="deck__count">${plural(cards.length, 'card')}</span>
                  <button type="button" class="btn btn--icon btn--ghost btn--sm btn--danger-ghost" data-delete-deck="${escapeHtml(s.id)}" aria-label="Delete ${escapeHtml(s.name)} deck" title="Delete deck">${icon('trash', 15)}</button>
                </div>
              </div>
              <h2 class="deck__title">${escapeHtml(s.name)}</h2>
              <p class="deck__meta">${known} of ${cards.length} marked as known</p>
              ${progressBar(percent, { label: `${s.name} deck mastery` })}
              <button type="button" class="btn btn--soft btn--sm" data-deck="${escapeHtml(s.id)}">Study this deck</button>
            </article>`;
        })
        .join('');
      hydrateProgress(decksEl);
    }

    function renderStudy() {
      const box = $('#study', container);
      if (!session.cards.length) {
        box.innerHTML = `
          <div class="empty">
            <span class="empty__icon">${icon('layers', 28)}</span>
            <h2 class="empty__title">No flashcards yet</h2>
            <p class="muted">Upload a PDF to generate flashcards automatically from your own notes, or create a card manually on any topic.</p>
            <div class="summary__actions">
              <button type="button" class="btn btn--primary" data-action="generate-pdf">${icon('sparkles', 18)}Generate from PDF</button>
              <button type="button" class="btn btn--soft" data-action="create">${icon('plus', 18)}Create flashcard</button>
            </div>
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
            <p class="study__title">${escapeHtml(subjectName(card.subject) || 'General & Notes')}: card ${session.index + 1} of ${total}</p>
            <p class="muted small" id="remaining">${plural(total - answered, 'card')} remaining</p>
          </div>
          <div class="study__top-actions">
            <span class="study__percent">${Math.round(percent)}%</span>
            <button type="button" class="btn btn--icon btn--ghost btn--sm btn--danger-ghost" data-action="delete-card" aria-label="Delete this flashcard" title="Delete card">${icon('trash', 16)}</button>
          </div>
        </div>
        ${progressBar(percent, { from: lastProgress, label: 'Session progress' })}

        <div class="flash-wrap">
          <button type="button" class="flashcard" id="flashcard" aria-label="Flip card. Question side is showing.">
            <span class="flashcard__inner">
              <span class="flashcard__face flashcard__front">
                ${subjectChip(card.subject)}
                <span class="flashcard__label">Question</span>
                <span class="flashcard__text">${renderMathHtml(card.front)}</span>
                <span class="flashcard__hint">Click or press Space to flip</span>
              </span>
              <span class="flashcard__face flashcard__back">
                ${subjectChip(card.subject)}
                <span class="flashcard__label">Answer</span>
                <span class="flashcard__text">${renderMathHtml(card.back)}</span>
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
      setCardStatus(card.id, status);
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

    function openPdfGen() {
      openGenerateCardsModal({
        onGenerated: (deckName) => {
          subject = deckName;
          startSession();
          lastProgress = 0;
          renderFilters();
          renderDecks();
          renderStudy();
          $('#study', container).scrollIntoView({ behavior: 'smooth', block: 'start' });
        },
      });
    }

    $('#generatePdfCardsBtn', container).addEventListener('click', openPdfGen);
    $('#createCard', container).addEventListener('click', () => openCardModal({ subject: subject === 'all' || subject === '__general__' ? '' : subject }));

    container.addEventListener('click', async (event) => {
      const deleteDeckBtn = event.target.closest('[data-delete-deck]');
      if (deleteDeckBtn) {
        const key = deleteDeckBtn.dataset.deleteDeck;
        const ok = await confirmModal({
          title: 'Delete flashcard deck?',
          message: `Remove all flashcards in "${deckLabelOf(key)}"?`,
          confirmLabel: 'Delete deck',
          danger: true,
        });
        if (!ok) return;
        deleteDeck(key);
        if (subject === key) subject = 'all';
        startSession();
        lastProgress = 0;
        renderFilters();
        renderDecks();
        renderStudy();
        toast('Deck deleted');
        return;
      }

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
      if (action === 'generate-pdf') openPdfGen();
      if (action === 'create') openCardModal({ subject: subject === 'all' || subject === '__general__' ? '' : subject });
      if (action === 'delete-card') {
        const card = session.cards[session.index];
        if (!card) return;
        deleteCard(card.id);
        startSession();
        if (session.index >= session.cards.length) session.index = Math.max(0, session.cards.length - 1);
        renderFilters();
        renderDecks();
        renderStudy();
        toast('Flashcard deleted');
      }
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
        if (event.target.tagName !== 'BUTTON') return;
        if (event.key === ' ' || event.key === 'Enter') return;
      }
      if (!session || session.done || !session.cards.length) return;
      if (event.key === 'ArrowLeft') go(-1);
      if (event.key === 'ArrowRight') go(1);
      if (event.key === ' ' && event.target === document.body) {
        event.preventDefault();
        flip();
      }
    };
    document.addEventListener('keydown', onKeyDown);

    const offData = on('data:changed', () => {
      renderFilters();
      renderDecks();
      const fresh = cardsFor(subject);
      if (session && !session.done && fresh.length !== session.cards.length) {
        session.cards = fresh;
        if (session.index >= session.cards.length) session.index = Math.max(0, session.cards.length - 1);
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
