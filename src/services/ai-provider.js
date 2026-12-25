// ---------------------------------------------------------------------------
// Dual AI Provider state, live health checks, and reusable selector control.
// Keeps Gemini AI (existing) and WEISS AI (local/cloud) strictly isolated.
// ---------------------------------------------------------------------------
import { getAiProvider, setAiProvider } from '../data/store.js';
import { on } from '../utils/events.js';
import { escapeHtml } from '../utils/dom.js';
import { icon } from '../utils/icons.js';
import { api } from './api.js';
import { waitForAuthReady } from './auth.js';

let cachedWeissHealth = null;
let lastCheckedAt = 0;
let inflight = null;

export const AI_PROVIDERS = {
  gemini: {
    id: 'gemini',
    label: 'Gemini AI',
    badge: 'Gemini API',
    modelLabel: 'Gemini 4 Hydrogen',
  },
  weiss: {
    id: 'weiss',
    label: 'MINDORA AI',
    badge: 'My Own AI',
    modelLabel: 'MINDORA LLM',
  },
};

export function getCachedWeissHealth() {
  return cachedWeissHealth;
}

export async function checkWeissHealth({ force = false } = {}) {
  const now = Date.now();
  if (!force && cachedWeissHealth && now - lastCheckedAt < 10_000) {
    return cachedWeissHealth;
  }
  if (inflight) return inflight;

  inflight = (async () => {
    try {
      await waitForAuthReady();
      const data = await api.weissHealth();
      cachedWeissHealth = data;
      lastCheckedAt = Date.now();
      return data;
    } catch {
      cachedWeissHealth = {
        running: false,
        status: 'unavailable',
        endpointMode: 'local',
        model: {
          name: 'MINDORA LLM',
          version: 'not-running',
          trained: false,
          status: 'unavailable',
        },
        detail: 'Cannot reach MINDORA AI backend proxy.',
      };
      lastCheckedAt = Date.now();
      return cachedWeissHealth;
    } finally {
      inflight = null;
    }
  })();

  return inflight;
}

export function formatWeissBadgeText(health = cachedWeissHealth) {
  if (!health) return 'MINDORA AI · Checking...';
  if (!health.running) return 'MINDORA AI · Unavailable';
  const model = health.model || {};
  const ver = model.version ? ` v${model.version}` : '';
  const name = model.name || 'MINDORA LLM';
  return `${name}${ver} · ${model.available === false ? 'Not ready' : 'Running'}`;
}

/**
 * Mounts a clean segmented Gemini AI | WEISS AI switcher inside `root`.
 */
export function mountAiSelector(root, { compact = false, showDetails = false } = {}) {
  if (!root) return () => {};
  let destroyed = false;

  const render = () => {
    if (destroyed) return;
    const provider = getAiProvider();
    const h = cachedWeissHealth;
    const weissRunning = Boolean(h?.running);
    const weissModel = h?.model?.name || 'MINDORA LLM';
    const weissVersion = h?.model?.version || 'not-running';
    const weissReady = Boolean(h?.running && h?.model?.available !== false);

    const statusTone = provider === 'gemini'
      ? 'is-ready'
      : weissReady
        ? 'is-ready'
        : weissRunning
          ? 'is-warn'
          : 'is-down';

    const statusText = provider === 'gemini'
      ? 'Gemini AI · Active'
      : !h
        ? 'Checking MINDORA AI...'
        : !weissRunning
          ? 'MINDORA AI · Not running'
          : `${weissModel} (${weissVersion})`;

    root.innerHTML = `
      <div class="ai-switch ${compact ? 'ai-switch--compact' : ''}" role="group" aria-label="AI model engine selector">
        <div class="ai-switch__seg">
          <button type="button" class="ai-switch__btn" data-ai-pick="gemini" aria-pressed="${provider === 'gemini'}" title="Use existing Google Gemini AI">
            ${icon('sparkles', 14)}<span>Gemini AI</span>
          </button>
          <button type="button" class="ai-switch__btn" data-ai-pick="weiss" aria-pressed="${provider === 'weiss'}" title="Use independent MINDORA AI local/cloud model">
            ${icon('brain', 14)}<span>MINDORA AI</span>
          </button>
        </div>
        ${
          showDetails
            ? `<span class="ai-switch__status ${statusTone}" title="${escapeHtml(h?.detail || statusText)}">
                 <span class="ai-switch__dot" aria-hidden="true"></span>
                 <span class="ai-switch__label">${escapeHtml(statusText)}</span>
               </span>`
            : provider === 'weiss'
              ? `<span class="ai-switch__dot-only ${statusTone}" title="${escapeHtml(statusText)}"></span>`
              : ''
        }
      </div>`;
  };

  const handleClick = async (event) => {
    const btn = event.target.closest('[data-ai-pick]');
    if (!btn) return;
    const next = btn.dataset.aiPick;
    setAiProvider(next);
    if (next === 'weiss') {
      await checkWeissHealth({ force: true });
    }
    render();
  };

  root.addEventListener('click', handleClick);
  const offProvider = on('ai-provider:changed', () => {
    if (getAiProvider() === 'weiss') {
      checkWeissHealth().then(() => render());
    }
    render();
  });
  const offSettings = on('settings', render);

  render();
  if (getAiProvider() === 'weiss' || showDetails) {
    checkWeissHealth().then(() => render());
  }

  return () => {
    destroyed = true;
    root.removeEventListener('click', handleClick);
    offProvider();
    offSettings();
  };
}
