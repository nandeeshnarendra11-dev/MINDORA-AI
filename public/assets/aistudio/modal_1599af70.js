import { icon } from '../utils/icons.js';
import { escapeHtml } from '../utils/dom.js';

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
let openCount = 0;

/**
 * Open a dialog.
 *   const modal = openModal({ title, body, footer, size, onMount })
 *   modal.close(value)   -> closes it
 *   modal.whenClosed     -> Promise that resolves with the close value
 * Any element with [data-close] closes the dialog.
 */
export function openModal({ title, body = '', footer = '', size = 'md', onMount } = {}) {
  const id = `modal-${Math.random().toString(36).slice(2, 8)}`;
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal modal--${size}" role="dialog" aria-modal="true" aria-labelledby="${id}-title" tabindex="-1">
      <header class="modal__head">
        <h2 class="modal__title" id="${id}-title">${escapeHtml(title)}</h2>
        <button type="button" class="btn btn--icon btn--ghost" data-close aria-label="Close dialog">${icon('x', 18)}</button>
      </header>
      <div class="modal__body">${body}</div>
      ${footer ? `<footer class="modal__foot">${footer}</footer>` : ''}
    </div>`;

  const dialog = backdrop.querySelector('.modal');
  const previouslyFocused = document.activeElement;
  let closed = false;
  let resolveClosed;
  const whenClosed = new Promise((resolve) => (resolveClosed = resolve));

  function close(value) {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeyDown);
    backdrop.classList.remove('is-open');
    setTimeout(() => {
      backdrop.remove();
      openCount -= 1;
      if (openCount === 0) document.body.classList.remove('has-modal');
      previouslyFocused?.focus?.();
      resolveClosed(value);
    }, 240);
  }

  function onKeyDown(event) {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close(false);
      return;
    }
    if (event.key !== 'Tab') return;
    const items = [...dialog.querySelectorAll(FOCUSABLE)];
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop) close(false);
  });
  backdrop.addEventListener('click', (event) => {
    if (event.target.closest('[data-close]')) close(false);
  });
  document.addEventListener('keydown', onKeyDown);

  document.getElementById('modalRoot').append(backdrop);
  openCount += 1;
  document.body.classList.add('has-modal');
  requestAnimationFrame(() => backdrop.classList.add('is-open'));

  const api = { el: dialog, close, whenClosed };
  onMount?.(dialog, api);

  const firstField = dialog.querySelector('[autofocus], .modal__body input, .modal__body select, .modal__body textarea');
  (firstField ?? dialog).focus();
  return api;
}

/** Yes/No dialog. Resolves to true only if the user confirms. */
export function confirmModal({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    const modal = openModal({
      title,
      size: 'sm',
      body: `<p class="modal__text">${escapeHtml(message)}</p>`,
      footer: `
        <button type="button" class="btn btn--ghost" data-close>Cancel</button>
        <button type="button" class="btn ${danger ? 'btn--danger' : 'btn--primary'}" data-confirm>${escapeHtml(confirmLabel)}</button>`,
      onMount: (el, api) => el.querySelector('[data-confirm]').addEventListener('click', () => api.close(true)),
    });
    modal.whenClosed.then((value) => resolve(value === true));
  });
}
