// NotebookLM-inspired conversation view (headings, bullets, source references,
// and notebook-isolated chat threads). Used in Study Workspace & floating widget.
import { icon, weissNotebookSymbol } from '../utils/icons.js';
import { escapeHtml, $ } from '../utils/dom.js';
import { renderMathHtml } from '../utils/math.js';
import { on } from '../utils/events.js';
import {
  getActiveNotebookId,
  getNotebook,
  getNotebookDocs,
  getNotebookSelectedDocs,
} from '../data/store.js';
import {
  getChat,
  askQuestion,
  retryQuestion,
  getSuggestions,
  getGeneralChat,
  askGeneralQuestion,
  retryGeneralQuestion,
  GENERAL_SUGGESTIONS,
} from '../services/chat.js';
import { getAiProvider } from '../data/store.js';
import { openDocument } from './doc-viewer.js';
import { openModal } from './modal.js';
import { toast } from './toast.js';
import { buildChatDiagramSvg, normalizeChatDiagram, renderChatDiagramHtml } from '../utils/diagram.js';

const BADGES = {
  ai: ['badge--live', 'Grounded in your PDFs'],
  'ai-general': ['badge--live', 'General AI'],
  demo: ['badge--demo', 'Sample response'],
};

function sourceCards(sources, notebookId) {
  if (!sources?.length) return '';
  const docs = getNotebookDocs(notebookId);
  return `
    <div class="sources">
      <p class="sources__label">${icon('bookOpen', 13)}<span>Source references</span></p>
      <ul class="sources__list">
        ${sources
          .map((s) => {
            const matched = docs.find((d) => d.title === s.doc || d.title.toLowerCase().includes(String(s.doc || '').toLowerCase()));
            const docAttr = matched ? `data-cite-doc="${escapeHtml(matched.id)}"` : '';
            const tagName = matched ? 'button type="button"' : 'div';
            const closeTag = matched ? '</button>' : '</div>';
            return `
          <li>
            <${tagName} class="source-card ${matched ? 'source-card--clickable' : ''}" ${docAttr}>
              <span class="source-card__icon">${icon('file', 15)}</span>
              <span class="source-card__content">
                <span class="source-card__doc">${escapeHtml(s.doc)} &middot; Page ${escapeHtml(s.page)}</span>
                ${s.snippet ? `<span class="source-card__snippet">${renderMathHtml(s.snippet)}</span>` : ''}
              </span>
            ${closeTag}
          </li>`;
          })
          .join('')}
      </ul>
    </div>`;
}

function messageHTML(m, index, notebookId, isGeneral = false) {
  if (m.role === 'user') {
    return `<div class="msg msg--user"><div class="msg__bubble">${renderMathHtml(m.text)}</div></div>`;
  }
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
  const badge = isGeneral ? ['badge--live', 'General AI'] : BADGES[m.kind];
  const engineBadge =
    m.provider === 'weiss'
      ? `<span class="badge badge--local">${escapeHtml(m.model?.name ? `MINDORA AI · ${m.model.name}` : 'MINDORA AI')}</span>`
      : m.provider === 'gemini'
        ? '<span class="badge badge--local">Gemini AI</span>'
        : '';
  const heading = m.heading ? `<h4 class="msg__heading">${renderMathHtml(m.heading)}</h4>` : '';
  const diagramHtml = m.diagram ? renderChatDiagramHtml(m.diagram, index) : '';
  return `
    <div class="msg msg--ai">
      <span class="msg__avatar">${icon('brain', 16)}</span>
      <div class="msg__body">
        <div class="msg__bubble">
          ${heading}
          ${(m.answer || []).map((p) => `<p>${renderMathHtml(p)}</p>`).join('')}
          ${m.bullets?.length ? `<ul>${m.bullets.map((b) => `<li>${renderMathHtml(b)}</li>`).join('')}</ul>` : ''}
          ${diagramHtml}
        </div>
        <div class="msg__meta-row">
          ${badge ? `<span class="badge ${badge[0]}">${badge[1]}</span>` : ''}
          ${engineBadge}
          <button type="button" class="msg__copy" data-copy-msg="${index}" aria-label="Copy answer">${icon('copy', 13)}Copy</button>
        </div>
        ${isGeneral ? '' : sourceCards(m.sources, notebookId)}
      </div>
    </div>`;
}

export function mountChatView(root, { variant = 'page', getNotebookId = null, mode = 'notebook' } = {}) {
  const isGeneral = mode === 'general';
  const inputId = `chatInput-${variant}`;
  const resolveNbId = () => (isGeneral ? null : typeof getNotebookId === 'function' ? getNotebookId() : getActiveNotebookId());

  root.classList.add('chatview');
  root.innerHTML = `
    <div class="chat__log" role="log" aria-live="polite" aria-label="Messages"></div>
    <div class="chat__footer">
      <div class="suggest" role="group" aria-label="Suggested questions"></div>
      <form class="composer glass">
        <label class="sr-only" for="${inputId}">Your question</label>
        <textarea id="${inputId}" rows="1" maxlength="600" placeholder="${isGeneral ? 'Ask any general question...' : "Ask a question about this notebook's sources..."}"></textarea>
        ${isGeneral ? '' : '<span class="composer__sources"></span>'}
        <button type="submit" class="btn btn--primary btn--icon-lg" aria-label="Send question">${icon('send', 20)}</button>
      </form>
    </div>`;

  const log = $('.chat__log', root);
  const input = $('textarea', root);
  const sendBtn = $('button[type="submit"]', root);
  let lastKey = '';

  function renderLog() {
    const nbId = resolveNbId();
    const { messages, pending, thread } = isGeneral ? getGeneralChat() : getChat(nbId);
    const nb = nbId ? getNotebook(nbId) : null;
    sendBtn.disabled = pending;

    if (!messages.length && !pending) {
      const engineName = getAiProvider() === 'weiss' ? 'MINDORA AI (Local / Cloud)' : 'Gemini AI';
      if (isGeneral) {
        log.innerHTML = `
          <div class="chat__empty">
            <span class="chat__empty-symbol">${weissNotebookSymbol(44)}</span>
            <h3 class="empty__title">General AI Assistant</h3>
            <p class="muted">Ask any general question using ${engineName}. This quick assistant works independently and does not read your uploaded PDFs.</p>
          </div>`;
        lastKey = 'general:0';
        return;
      }

      const total = nbId ? getNotebookDocs(nbId).length : 0;
      const picked = nbId ? getNotebookSelectedDocs(nbId).length : 0;
      log.innerHTML = `
        <div class="chat__empty">
          <span class="chat__empty-symbol">${weissNotebookSymbol(44)}</span>
          <h3 class="empty__title">${nb ? escapeHtml(nb.title) : `Start studying with ${engineName}`}</h3>
          <p class="muted">${
            total && picked
              ? `${picked} of ${total} sources active in this notebook. Ask a question using ${engineName} for structured answers with page citations.`
              : total
                ? `No PDFs selected — asking ${engineName} directly without PDFs. Tick sources on the left for page-cited answers.`
                : `Ask any question directly using ${engineName}, or add a PDF source on the left for page-cited answers.`
          }</p>
        </div>`;
      lastKey = `${nbId}:${thread?.id ?? ''}:0`;
      return;
    }

    log.innerHTML =
      messages.map((m, i) => messageHTML(m, i, nbId, isGeneral)).join('') +
      (pending
        ? `<div class="msg msg--ai" role="status" aria-label="MINDORA AI is writing a reply">
             <span class="msg__avatar">${icon('brain', 16)}</span>
             <div class="msg__body"><div class="msg__bubble typing"><span></span><span></span><span></span></div></div>
           </div>`
        : '');

    const key = isGeneral
      ? `general:${messages.length}:${pending}`
      : `${nbId}:${thread?.id ?? ''}:${messages.length}:${pending}`;
    if (key !== lastKey) log.scrollTo({ top: log.scrollHeight, behavior: 'smooth' });
    lastKey = key;
  }

  function renderSourceLabel() {
    if (isGeneral) return;
    const nbId = resolveNbId();
    const n = nbId ? getNotebookSelectedDocs(nbId).length : 0;
    $('.composer__sources', root).textContent = n ? `${n} ${n === 1 ? 'source' : 'sources'}` : 'No PDF · General';
    input.placeholder = n
      ? "Ask a question about this notebook's sources..."
      : 'Ask any question (no PDF required)...';
  }

  let suggestToken = 0;
  async function renderSuggestions() {
    if (isGeneral) {
      $('.suggest', root).innerHTML = GENERAL_SUGGESTIONS
        .map((q) => `<button type="button" class="suggest__chip" data-suggest="${escapeHtml(q)}">${escapeHtml(q)}</button>`)
        .join('');
      return;
    }
    const mine = ++suggestToken;
    const list = await getSuggestions(resolveNbId());
    if (mine !== suggestToken) return;
    $('.suggest', root).innerHTML = list
      .map((q) => `<button type="button" class="suggest__chip" data-suggest="${escapeHtml(q)}">${escapeHtml(q)}</button>`)
      .join('');
  }

  const send = () => {
    const text = input.value;
    if (!text.trim()) return;
    input.value = '';
    input.style.height = '';
    if (isGeneral) askGeneralQuestion(text);
    else askQuestion(text, resolveNbId());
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

  root.addEventListener('click', async (event) => {
    const chip = event.target.closest('[data-suggest]');
    if (chip) {
      if (isGeneral) askGeneralQuestion(chip.dataset.suggest);
      else askQuestion(chip.dataset.suggest, resolveNbId());
      return;
    }
    const retry = event.target.closest('[data-retry]');
    if (retry) {
      if (isGeneral) retryGeneralQuestion(Number(retry.dataset.retry));
      else retryQuestion(Number(retry.dataset.retry), resolveNbId());
      return;
    }
    const copyBtn = event.target.closest('[data-copy-msg]');
    if (copyBtn) {
      const idx = Number(copyBtn.dataset.copyMsg);
      const { messages } = isGeneral ? getGeneralChat() : getChat(resolveNbId());
      const m = messages[idx];
      if (!m) return;
      const plain = [m.heading, ...(m.answer || []), ...(m.bullets || []).map((b) => `- ${b}`)].filter(Boolean).join('\n\n');
      try {
        await navigator.clipboard.writeText(plain);
        toast('Answer copied');
      } catch {
        toast('Could not copy answer.', { type: 'error' });
      }
      return;
    }
    const expandDiagBtn = event.target.closest('[data-expand-diagram]');
    if (expandDiagBtn) {
      const idx = Number(expandDiagBtn.dataset.expandDiagram);
      const { messages } = isGeneral ? getGeneralChat() : getChat(resolveNbId());
      const diag = normalizeChatDiagram(messages[idx]?.diagram);
      if (!diag) return;
      openModal({
        title: diag.title,
        size: 'xl',
        body: `<div class="chat-diagram__modal-wrap">${buildChatDiagramSvg(diag)}</div>`,
        footer: `<button type="button" class="btn btn--primary" data-close>Close</button>`,
      });
      return;
    }
    const dlDiagBtn = event.target.closest('[data-download-diagram]');
    if (dlDiagBtn) {
      const idx = Number(dlDiagBtn.dataset.downloadDiagram);
      const { messages } = isGeneral ? getGeneralChat() : getChat(resolveNbId());
      const diag = normalizeChatDiagram(messages[idx]?.diagram);
      if (!diag) return;
      const svg = buildChatDiagramSvg(diag);
      const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(diag.title || 'diagram').replace(/[^\w-]+/g, '_')}.svg`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast('Diagram downloaded (.svg)');
      return;
    }
    if (!isGeneral) {
      const citeBtn = event.target.closest('[data-cite-doc]');
      if (citeBtn) {
        const doc = getNotebookDocs(resolveNbId()).find((d) => d.id === citeBtn.dataset.citeDoc);
        if (doc) openDocument(doc);
      }
    }
  });

  const refresh = () => {
    renderLog();
    renderSourceLabel();
    renderSuggestions();
  };

  const offs = isGeneral
    ? [on('general-chat:changed', renderLog), on('ai-provider:changed', renderLog)]
    : [on('chat:changed', renderLog), on('data:changed', refresh), on('ai-provider:changed', renderLog)];

  refresh();

  return {
    refresh,
    focus: () => input.focus({ preventScroll: true }),
    destroy: () => offs.forEach((off) => off()),
  };
}
