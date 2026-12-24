// The floating brain button (bottom-right of EVERY page) and its chat panel.
import { icon } from '../utils/icons.js';
import { $ } from '../utils/dom.js';
import { on, emit } from '../utils/events.js';
import { getChat, clearChat } from '../services/chat.js';
import { toast } from './toast.js';
import { mountChatView } from './chat-view.js';

export function mountChatWidget(root) {
  root.innerHTML = `
    <section class="widget glass" id="chatWidget" role="dialog" aria-label="WEISS AI chat" aria-hidden="true">
      <header class="widget__head">
        <div class="widget__title">
          <span class="widget__mark">${icon('brain', 20)}</span>
          <div><h2>WEISS AI</h2><p class="muted small">Answers from your selected sources</p></div>
        </div>
        <div class="widget__actions">
          <a class="btn btn--icon btn--ghost btn--sm" href="#/assistant" data-open-workspace aria-label="Open the full workspace">${icon('external', 16)}</a>
          <button type="button" class="btn btn--icon btn--ghost btn--sm" data-clear aria-label="Clear conversation">${icon('trash', 16)}</button>
          <button type="button" class="btn btn--icon btn--ghost btn--sm" data-close aria-label="Close chat">${icon('x', 18)}</button>
        </div>
      </header>
      <div class="widget__body"></div>
    </section>

    <button type="button" class="brain-fab" id="brainFab" aria-label="Ask WEISS AI" aria-expanded="false" aria-controls="chatWidget">
      <span class="brain-fab__halo" aria-hidden="true"></span>
      <span class="brain-fab__ring" aria-hidden="true"></span>
      <span class="brain-fab__ring brain-fab__ring--late" aria-hidden="true"></span>
      <span class="brain-fab__core">${icon('brain', 30, 'brain-fab__icon')}</span>
      <span class="brain-fab__tip" aria-hidden="true">Ask WEISS AI</span>
    </button>`;

  const fab = $('#brainFab', root);
  const panel = $('#chatWidget', root);
  const view = mountChatView($('.widget__body', root), { variant: 'widget' });
  const onWorkspace = () => location.hash.startsWith('#/assistant');

  function setOpen(open) {
    panel.classList.toggle('is-open', open);
    panel.setAttribute('aria-hidden', String(!open));
    fab.setAttribute('aria-expanded', String(open));
    fab.setAttribute('aria-label', open ? 'Close WEISS AI chat' : 'Ask WEISS AI');
    if (open) setTimeout(() => view.focus(), 60);
  }

  fab.addEventListener('click', () => {
    // The full workspace already has a chat, so just jump to it.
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
    clearChat();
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

  // The brain "thinks" (spins faster) while an answer is being prepared.
  on('chat:changed', () => fab.classList.toggle('is-thinking', getChat().pending));
}
