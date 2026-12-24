import { icon } from '../utils/icons.js';
import { escapeHtml, $ } from '../utils/dom.js';
import { getSettings, updateSettings, resetAll } from '../data/store.js';
import { api, USE_DEMO, API_BASE } from '../services/api.js';
import { toast } from '../components/toast.js';
import { confirmModal } from '../components/modal.js';
import { forgetAllLocalFiles } from '../components/doc-viewer.js';

export default {
  id: 'settings',
  title: 'Settings',
  skeleton: 'generic',

  mount(container) {
    const s = getSettings();
    container.innerHTML = `
      <header class="page-head">
        <div>
          <h1 class="page-title">Make WEISS OS yours</h1>
          <p class="page-sub">Preferences are saved in this browser only.</p>
        </div>
      </header>

      <div class="settings">
        <section class="panel glass" aria-labelledby="setProfile">
          <h2 class="card-title" id="setProfile">Profile</h2>
          <form class="form" id="nameForm" novalidate>
            <div class="field">
              <label for="nameInput">Your name</label>
              <input class="input" id="nameInput" maxlength="30" value="${escapeHtml(s.name)}" autocomplete="given-name" />
              <p class="field__hint">Used for the greeting on the overview page. Leave it empty to hide it.</p>
            </div>
            <button type="submit" class="btn btn--primary">Save name</button>
          </form>
        </section>

        <section class="panel glass" aria-labelledby="setLook">
          <h2 class="card-title" id="setLook">Appearance and motion</h2>
          <div class="setting-row">
            <div><p class="setting-row__title">Reduce motion</p><p class="muted small">Turns off animations. Also follows your system setting automatically.</p></div>
            <label class="switch"><input type="checkbox" id="motionToggle" role="switch" ${s.reduceMotion ? 'checked' : ''} aria-label="Reduce motion" /><span class="switch__track"></span></label>
          </div>
          <div class="setting-row">
            <div><p class="setting-row__title">Start with a collapsed sidebar</p><p class="muted small">Gives the content more room on laptops.</p></div>
            <label class="switch"><input type="checkbox" id="collapseToggle" role="switch" ${s.sidebarCollapsed ? 'checked' : ''} aria-label="Collapse sidebar" /><span class="switch__track"></span></label>
          </div>
        </section>

        <section class="panel glass" aria-labelledby="setApi">
          <h2 class="card-title" id="setApi">Backend connection</h2>
          <p class="muted">${USE_DEMO ? 'Demo mode is on. Sample data is used and nothing is sent to a server.' : `Connected mode. Requests go to <code>${escapeHtml(API_BASE || '/api (Vite proxy)')}</code>.`}</p>
          <div class="setting-actions">
            <button type="button" class="btn btn--soft" id="testApi">${icon('server', 18)}Test connection</button>
            <p class="muted small" id="apiStatus" role="status"></p>
          </div>
        </section>

        <section class="panel glass" aria-labelledby="setData">
          <h2 class="card-title" id="setData">Local demo storage</h2>
          <p class="notice notice--info">${icon('info', 18)}<span>Your tasks, flashcards, scores and settings are kept in this browser's localStorage. This is a demo store, not a secure account: anyone using this browser can read it, and clearing browser data removes it. Never store passwords or private information here.</span></p>
          <button type="button" class="btn btn--danger-soft" id="resetBtn">${icon('trash', 18)}Reset demo data</button>
        </section>
      </div>`;

    $('#nameForm', container).addEventListener('submit', (event) => {
      event.preventDefault();
      const name = $('#nameInput', container).value.trim();
      updateSettings({ name });
      toast(name ? `Saved. Hello, ${name}` : 'Name removed');
    });

    $('#motionToggle', container).addEventListener('change', (event) => {
      updateSettings({ reduceMotion: event.target.checked });
      toast(event.target.checked ? 'Animations reduced' : 'Animations restored', { type: 'info' });
    });

    $('#collapseToggle', container).addEventListener('change', (event) => {
      updateSettings({ sidebarCollapsed: event.target.checked });
    });

    $('#testApi', container).addEventListener('click', async () => {
      const status = $('#apiStatus', container);
      status.textContent = 'Checking...';
      try {
        const result = await api.health();
        status.textContent = result.mode === 'demo' ? 'Demo mode: no server is needed.' : 'Connected to the FastAPI backend.';
        toast(result.mode === 'demo' ? 'Demo mode is on' : 'Backend is reachable', { type: 'info' });
      } catch (err) {
        status.textContent = err.message;
        toast(err.message, { type: 'error' });
      }
    });

    $('#resetBtn', container).addEventListener('click', async () => {
      const ok = await confirmModal({
        title: 'Reset demo data?',
        message: 'This removes your tasks, custom flashcards, quiz scores and uploaded entries from this browser, and restores the sample content.',
        confirmLabel: 'Reset',
        danger: true,
      });
      if (!ok) return;
      forgetAllLocalFiles();
      resetAll();
      toast('Demo data reset');
      location.hash = '#/overview';
    });
  },
};
