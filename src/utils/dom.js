// Small DOM helpers.

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

// Always escape text that came from a user (task titles, file names, ...).
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

export function uid(prefix = 'id') {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Animate progress bars and score rings.
 *   <div class="progress" data-progress="60" data-from="20">  -> bar grows 20% -> 60%
 *   <circle data-ring="80">                                   -> ring draws to 80%
 * Values are applied through CSS variables so the CSS handles the transition.
 */
export function hydrateProgress(root = document) {
  const bars = $$('[data-progress]', root);
  const rings = $$('[data-ring]', root);
  bars.forEach((el) => el.style.setProperty('--value', `${el.dataset.from ?? 0}%`));
  rings.forEach((el) => el.style.setProperty('--dash', '0'));
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      bars.forEach((el) => el.style.setProperty('--value', `${el.dataset.progress}%`));
      rings.forEach((el) => el.style.setProperty('--dash', String(Number(el.dataset.ring) * 3.267)));
    }),
  );
}

export function progressBar(percent, { from = 0, label = 'Progress', tone = '' } = {}) {
  const value = Math.max(0, Math.min(100, Math.round(percent)));
  return `<div class="progress ${tone}" role="progressbar" aria-label="${escapeHtml(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${value}" data-progress="${value}" data-from="${from}"><span class="progress__bar"></span></div>`;
}
