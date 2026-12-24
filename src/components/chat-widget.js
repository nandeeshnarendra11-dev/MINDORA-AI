// The floating brain button (bottom-right of EVERY page) and its chat panel.
import { icon } from '../utils/icons.js';
import { $ } from '../utils/dom.js';
import { on, emit } from '../utils/events.js';
import { getAiProvider } from '../data/store.js';
import { isAnyChatPending, clearGeneralChat } from '../services/chat.js';
import { mountAiSelector } from '../services/ai-provider.js';
import { toast } from './toast.js';
import { mountChatView } from './chat-view.js';

export function mountChatWidget(root) {
  root.innerHTML = `
    <section class="widget glass" id="chatWidget" role="dialog" aria-label="MINDORA AI General Assistant" aria-hidden="true">
      <header class="widget__head">
        <div class="widget__title">
          <span class="widget__mark">${icon('brain', 20)}</span>
          <div><h2 id="widgetTitleText">MINDORA AI</h2><p class="muted small" id="widgetSubtitle">General AI Assistant</p></div>
        </div>
        <div class="widget__actions">
          <a class="btn btn--icon btn--ghost btn--sm" href="#/assistant" data-open-workspace aria-label="Open PDF study workspace">${icon('external', 16)}</a>
          <button type="button" class="btn btn--icon btn--ghost btn--sm" data-clear aria-label="Clear conversation">${icon('trash', 16)}</button>
          <button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Close chat">${icon('x', 18)}</button>
        </div>
      </header>
      <div class="widget__engine" id="widgetAiSwitch"></div>
      <div class="widget__body"></div>
    </section>

    <button type="button" class="brain-fab" id="brainFab" aria-label="Ask MINDORA AI" aria-expanded="false" aria-controls="chatWidget">
      <span class="brain-fab__halo" aria-hidden="true"></span>
      <span class="brain-fab__ring" aria-hidden="true"></span>
      <span class="brain-fab__ring brain-fab__ring--late" aria-hidden="true"></span>
      <span class="brain-fab__core">${icon('brain', 30, 'brain-fab__icon')}</span>
      <span class="brain-fab__tip" id="brainFabTip" aria-hidden="true">Ask MINDORA AI</span>
    </button>`;

  const fab = $('#brainFab', root);
  const fabTip = $('#brainFabTip', root);
  const panel = $('#chatWidget', root);
  const titleText = $('#widgetTitleText', root);
  const subtitle = $('#widgetSubtitle', root);
  const view = mountChatView($('.widget__body', root), { variant: 'widget', mode: 'general' });
  mountAiSelector($('#widgetAiSwitch', root), { compact: true, showDetails: true });
  const onWorkspace = () => location.hash.startsWith('#/assistant');

  const activeEngine = () => (getAiProvider() === 'weiss' ? 'MINDORA AI' : 'Gemini AI');

  const syncSubtitle = () => {
    const engine = activeEngine();
    const isOpen = panel.classList.contains('is-open');
    titleText.textContent = engine;
    panel.setAttribute('aria-label', `${engine} General Assistant`);
    subtitle.textContent = `${engine} · General AI Assistant`;
    if (fabTip) fabTip.textContent = `Ask ${engine}`;
    fab.setAttribute('aria-label', isOpen ? `Close ${engine} chat` : `Ask ${engine}`);
  };

  function setOpen(open) {
    panel.classList.toggle('is-open', open);
    panel.setAttribute('aria-hidden', String(!open));
    fab.setAttribute('aria-expanded', String(open));
    syncSubtitle();
    if (open) {
      setTimeout(() => view.focus(), 60);
    }
  }

  fab.addEventListener('click', () => {
    if (onWorkspace()) {
      emit('focus:chat');
      return;
    }
    setOpen(!panel.classList.contains('is-open'));
  });
  $('[data-close]', root).addEventListener('click', () => {
    setOpen(false);
    fab.focus();
  });
  $('[data-clear]', root).addEventListener('click', () => {
    clearGeneralChat();
    toast('Conversation cleared');
  });
  $('[data-open-workspace]', root).addEventListener('click', () => setOpen(false));

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && panel.classList.contains('is-open') && !document.body.classList.contains('has-modal')) {
      setOpen(false);
      fab.focus();
    }
  });
  window.addEventListener('hashchange', () => onWorkspace() && setOpen(false));

  const syncThinking = () => fab.classList.toggle('is-thinking', isAnyChatPending());
  on('chat:changed', syncThinking);
  on('general-chat:changed', syncThinking);
  on('ai-provider:changed', syncSubtitle);
  syncSubtitle();
}
