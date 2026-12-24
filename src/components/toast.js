import { icon } from '../utils/icons.js';
import { escapeHtml } from '../utils/dom.js';

const ICONS = { success: 'checkCircle', error: 'alert', info: 'info' };

/** Show a short message. type: 'success' | 'error' | 'info' */
export function toast(message, { type = 'success', duration = 3800 } = {}) {
  const region = document.getElementById('toastRegion');
  const el = document.createElement('div');
  el.className = `toast toast--${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = `
    <span class="toast__icon">${icon(ICONS[type] ?? 'info', 20)}</span>
    <p class="toast__msg">${escapeHtml(message)}</p>
    <button type="button" class="toast__close" aria-label="Dismiss message">${icon('x', 16)}</button>`;
  region.append(el);
  requestAnimationFrame(() => el.classList.add('is-visible'));

  const remove = () => {
    el.classList.remove('is-visible');
    setTimeout(() => el.remove(), 260);
  };
  const timer = setTimeout(remove, duration);
  el.querySelector('.toast__close').addEventListener('click', () => {
    clearTimeout(timer);
    remove();
  });
}
