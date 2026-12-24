// The chat itself (messages + suggestions + composer). Used twice: in the
// Studio page and in the floating brain-button panel. Both share one conversation.
import { icon } from '../utils/icons.js';
import { escapeHtml, $ } from '../utils/dom.js';
import { on } from '../utils/events.js';
import { getSelectedDocs, getDocuments } from '../data/store.js';
import { getChat, askQuestion, retryQuestion, getSuggestions } from '../services/chat.js';

const BADGES = {
  extractive: ['badge--local', 'Passages found in your PDFs (keyword search, not AI-written)'],
  demo: ['badge--demo', 'Demo response, not generated from your documents'],
};

function sourceCards(sources) {
  if (!sources?.length) return '';
  return `
    <div class="sources">
      <ul class="sources__list">
        ${sources
          .map(
            (s) => `
          <li class="source-card">
            <span class="source-card__icon">${icon('file', 16)}</span>
            <div>
              <p class="source-card__doc">${escapeHtml(s.doc)} &middot; Page ${escapeHtml(s.page)}</p>
              ${s.snippet ? `<p class="source-card__snippet">${escapeHtml(s.snippet)}</p>` : ''}
            </div>
          </li>`,
          )
          .join('')}
      </ul>
    </div>`;
}

function messageHTML(m, index) {
  if (m.role === 'user') return `<div class="msg msg--user"><div class="msg__bubble">${escapeHtml(m.text)}</div></div>`;
  if (m.role === 'error') {
    return `
      <div class="msg msg--ai">
        <span class="msg__avatar msg__avatar--error">${icon('alert', 16)}</span>
        <div class="msg__body">
          <div class="msg__bubble msg__bubble--error" role="alert">
            <p>${escapeHtml(m.text)}</p>
            <button type="button" class="btn btn--soft btn--sm" data-retry="${index}">${icon('retry', 16)}Try again</button>
          </div>
        </div>
      </div>`;
  }
  const badge = BADGES[m.kind];
  return `
    <div class="msg msg--ai">
      <span class="msg__avatar">${icon('brain', 16)}</span>
      <div class="msg__body">
        <div class="msg__bubble">
          ${m.answer.map((p) => `<p>${escapeHtml(p)}</p>`).join('')}
          ${m.bullets?.length ? `<ul>${m.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('')}</ul>` : ''}
        </div>
        ${badge ? `<span class="badge ${badge[0]}">${badge[1]}</span>` : ''}
        ${sourceCards(m.sources)}
      </div>
    </div>`;
}

/**
 * @param {HTMLElement} root
 * @param {{ variant: string }} options  used to keep element ids unique
 * @returns {{ focus: () => void, destroy: () => void }}
 */
export function mountChatView(root, { variant = 'page' } = {}) {
  const inputId = `chatInput-${variant}`;
  root.classList.add('chatview');
  root.innerHTML = `
    <div class="chat__log" role="log" aria-live="polite" aria-label="Messages"></div>
    <div class="chat__footer">
      <div class="suggest" role="group" aria-label="Suggested questions"></div>
      <form class="composer glass">
        <label class="sr-only" for="${inputId}">Your question</label>
        <textarea id="${inputId}" rows="1" maxlength="600" placeholder="Ask about your sources"></textarea>
        <span class="composer__sources"></span>
        <button type="submit" class="btn btn--primary btn--icon-lg" aria-label="Send question">${icon('send', 20)}</button>
      </form>
    </div>`;

  const log = $('.chat__log', root);
  const input = $('textarea', root);
  const sendBtn = $('button[type="submit"]', root);
  let lastCount = -1;

  function renderLog() {
    const { messages, pending } = getChat();
    sendBtn.disabled = pending;
    if (!messages.length && !pending) {
      const total = getDocuments().length;
      const picked = getSelectedDocs().length;
      log.innerHTML = `
        <div class="chat__empty">
          <span class="empty__icon">${icon('brain', 28)}</span>
          <h3 class="empty__title">${total ? 'Ask about your sources' : 'Add a PDF to begin'}</h3>
          <p class="muted">${total ? `${picked} of ${total} sources selected. Answers show the document and page they came from.` : 'Upload a PDF as a source, then ask questions about it.'}</p>
        </div>`;
      lastCount = 0;
      return;
    }
    log.innerHTML =
      messages.map(messageHTML).join('') +
      (pending
        ? `<div class="msg msg--ai" role="status" aria-label="WEISS AI is writing a reply">
             <span class="msg__avatar">${icon('brain', 16)}</span>
             <div class="msg__body"><div class="msg__bubble typing"><span></span><span></span><span></span></div></div>
           </div>`
        : '');
    if (messages.length !== lastCount || pending) log.scrollTo({ top: log.scrollHeight, behavior: 'smooth' });
    lastCount = messages.length;
  }

  function renderSourceLabel() {
    const n = getSelectedDocs().length;
    $('.composer__sources', root).textContent = `${n} ${n === 1 ? 'source' : 'sources'}`;
  }

  let suggestToken = 0;
  async function renderSuggestions() {
    const mine = ++suggestToken;
    const list = await getSuggestions();
    if (mine !== suggestToken) return;
    $('.suggest', root).innerHTML = list.map((q) => `<button type="button" class="suggest__chip" data-suggest="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join('');
  }

  const send = () => {
    const text = input.value;
    if (!text.trim()) return;
    input.value = '';
    input.style.height = '';
    askQuestion(text);
  };

  $('.composer', root).addEventListener('submit', (event) => {
    event.preventDefault();
    send();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  });
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 140)}px`;
  });
  root.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-suggest]');
    if (chip) askQuestion(chip.dataset.suggest);
    const retry = event.target.closest('[data-retry]');
    if (retry) retryQuestion(Number(retry.dataset.retry));
  });

  const offs = [
    on('chat:changed', renderLog),
    on('data:changed', () => {
      renderSourceLabel();
      renderSuggestions();
      if (!getChat().messages.length) renderLog();
    }),
  ];

  renderLog();
  renderSourceLabel();
  renderSuggestions();

  return {
    focus: () => input.focus({ preventScroll: true }),
    destroy: () => offs.forEach((off) => off()),
  };
}
