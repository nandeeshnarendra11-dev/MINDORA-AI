import { icon } from '../utils/icons.js';
import { escapeHtml, $ } from '../utils/dom.js';
import { initials } from '../utils/format.js';
import { getSettings, updateSettings, resetAll, getAiProvider } from '../data/store.js';
import { api } from '../services/api.js';
import { mountAiSelector, checkWeissHealth } from '../services/ai-provider.js';
import { on } from '../utils/events.js';
import { toast } from '../components/toast.js';
import { confirmModal } from '../components/modal.js';
import { forgetAllLocalFiles } from '../components/doc-viewer.js';
import {
  getCurrentUser,
  updateUserProfileName,
  sendPasswordReset,
  resendVerificationEmail,
  refreshAuthUser,
  logoutUser,
  mapAuthError,
} from '../services/auth.js';
import { getFirebaseConfigSummary } from '../services/firebase.js';

export default {
  id: 'settings',
  title: 'Settings',
  skeleton: 'generic',

  mount(container) {
    const s = getSettings();
    const user = getCurrentUser();
    const displayName = user?.fullName || s.name || 'Student';
    const userEmail = user?.email || '';
    const isGoogle = user?.authProvider === 'google.com';
    const isVerified = Boolean(user?.emailVerified || isGoogle);
    const safePhoto = user?.photoURL && /^https:\/\//i.test(user.photoURL) ? user.photoURL : null;
    const avatarHtml = safePhoto
      ? `<img src="${escapeHtml(safePhoto)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:inherit;" referrerpolicy="no-referrer" />`
      : escapeHtml(initials(displayName));
    const fbCfg = getFirebaseConfigSummary();

    container.innerHTML = `
      <header class="page-head">
        <div>
          <h1 class="page-title">Make MINDORA AI yours</h1>
          <p class="page-sub">Your profile and study workspace are synced to your Firebase account.</p>
        </div>
      </header>

      <div class="settings">
        <section class="panel glass" aria-labelledby="setProfile">
          <h2 class="card-title" id="setProfile">Profile &amp; Account</h2>
          <div class="profile-summary">
            <span class="avatar" id="settingsAvatar">${avatarHtml}</span>
            <div class="profile-summary__meta">
              <p class="profile-summary__name" id="settingsDisplayName">${escapeHtml(displayName)}</p>
              <p class="muted small">${escapeHtml(userEmail)}</p>
            </div>
            <span class="badge ${isVerified ? 'badge--live' : 'badge--local'}">${isGoogle ? 'Google Sign-In' : isVerified ? 'Verified Email' : 'Unverified Email'}</span>
          </div>
          ${
            !isVerified && userEmail
              ? `<p class="notice notice--info">${icon('mail', 18)}<span>Your email address is not verified yet. Check your inbox or <button type="button" class="link-btn" id="resendVerifyBtn">resend verification email</button> &middot; <button type="button" class="link-btn" id="checkVerifyBtn">I verified it</button>.</span></p>`
              : ''
          }
          <form class="form" id="nameForm" novalidate>
            <div class="field">
              <label for="nameInput">Full name</label>
              <input class="input" id="nameInput" maxlength="80" value="${escapeHtml(displayName)}" autocomplete="name" />
              <p class="field__hint">Saved to your Firebase account profile and displayed in greetings, sidebar, and menus.</p>
            </div>
            <div class="setting-actions">
              <button type="submit" class="btn btn--primary" id="saveNameBtn">Save name</button>
              ${
                !isGoogle && userEmail
                  ? `<button type="button" class="btn btn--soft" id="sendResetBtn">${icon('lock', 17)}Send password reset email</button>`
                  : ''
              }
              <button type="button" class="btn btn--soft" id="settingsLogoutBtn">${icon('logOut', 17)}Log out</button>
            </div>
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
          <div class="panel__head">
            <div>
              <h2 class="card-title" id="setApi">Dual AI Engine (Gemini AI &amp; MINDORA AI)</h2>
              <p class="muted small">Switch between Google Gemini AI and your own independent MINDORA AI backend. MINDORA AI never falls back to Gemini.</p>
            </div>
            <div id="settingsAiSwitch"></div>
          </div>

          <div class="weiss-diag-grid" id="weissDiagGrid"></div>

          <div class="setting-actions">
            <button type="button" class="btn btn--soft" id="testApi">${icon('server', 18)}Check both AI engines</button>
            <p class="muted small" id="apiStatus" role="status"></p>
          </div>
        </section>

        <section class="panel glass" aria-labelledby="setData">
          <h2 class="card-title" id="setData">Account storage &amp; reset</h2>
          <p class="notice notice--info">${icon('info', 18)}<span>Notebooks, PDF metadata, conversations, flashcards, quizzes, study tasks, and AI Exam Studio history are saved privately under your Firebase account (${escapeHtml(fbCfg.projectId || 'configured project')}). Extracted PDF text is also cached locally in IndexedDB for fast search and chat.</span></p>
          <button type="button" class="btn btn--danger-soft" id="resetBtn">${icon('trash', 18)}Reset my workspace data</button>
        </section>
      </div>`;

    const unmountSwitch = mountAiSelector($('#settingsAiSwitch', container), { compact: false, showDetails: true });

    async function refreshDiagnostics({ force = false, showToast = false } = {}) {
      const status = $('#apiStatus', container);
      const grid = $('#weissDiagGrid', container);
      status.textContent = 'Checking Gemini AI and MINDORA AI...';

      const [geminiRes, weissRes] = await Promise.allSettled([api.health(), checkWeissHealth({ force })]);
      const g = geminiRes.status === 'fulfilled' ? geminiRes.value : null;
      const w = weissRes.status === 'fulfilled' ? weissRes.value : null;

      const active = getAiProvider();
      const caps = w?.capabilities || {};
      const model = w?.model || {};

      grid.innerHTML = `
        <div class="weiss-diag-item">
          <span class="weiss-diag-item__k">Gemini AI (Existing)</span>
          <strong class="weiss-diag-item__v">${g?.aiReady ? 'Connected & Ready' : g ? 'Key missing' : 'Unreachable'}</strong>
          <span class="muted small">${active === 'gemini' ? 'Currently active engine' : 'Standby (independent)'}</span>
        </div>
        <div class="weiss-diag-item">
          <span class="weiss-diag-item__k">MINDORA LLM (${escapeHtml(w?.endpointMode || 'local')})</span>
          <strong class="weiss-diag-item__v">${w?.running ? escapeHtml(`${model.name || 'MINDORA LLM'} (${model.version || 'local'})`) : 'Not running'}</strong>
          <span class="muted small">${w?.running ? (model.trained ? 'Fine-tuned LoRA checkpoint' : 'Base model weights') : escapeHtml(w?.detail || 'Start backend service')}</span>
        </div>
        <div class="weiss-diag-item">
          <span class="weiss-diag-item__k">MINDORA OCR (Printed / Handwritten)</span>
          <strong class="weiss-diag-item__v">${caps.ocrPrinted?.available ? 'PaddleOCR Ready' : 'Not running'}</strong>
          <span class="muted small">Handwritten: ${escapeHtml(caps.ocrHandwritten?.status || 'not_configured')}</span>
        </div>
        <div class="weiss-diag-item">
          <span class="weiss-diag-item__k">MINDORA PDF &amp; Knowledge Engine</span>
          <strong class="weiss-diag-item__v">${caps.knowledgeEngine?.available ? `${caps.knowledgeEngine.indexedDocuments || 0} docs indexed` : 'Offline'}</strong>
          <span class="muted small">${escapeHtml(caps.knowledgeEngine?.vectorBackend || 'FAISS / BGE-small')}</span>
        </div>`;

      const summary = `Gemini AI: ${g?.aiReady ? 'ready' : 'unavailable'} · MINDORA AI: ${w?.running ? 'running' : 'unavailable'}`;
      status.textContent = summary;
      if (showToast) {
        toast(summary, { type: (active === 'gemini' ? g?.aiReady : w?.running) ? 'success' : 'info' });
      }
    }

    const offProvider = on('ai-provider:changed', () => refreshDiagnostics({ force: false }));
    refreshDiagnostics({ force: false });

    $('#nameForm', container).addEventListener('submit', async (event) => {
      event.preventDefault();
      const name = $('#nameInput', container).value.trim();
      if (!name) {
        toast('Please enter your name', { type: 'error' });
        return;
      }
      const btn = $('#saveNameBtn', container);
      btn.disabled = true;
      try {
        await updateUserProfileName(name);
        updateSettings({ name });
        if (!safePhoto) $('#settingsAvatar', container).textContent = initials(name);
        $('#settingsDisplayName', container).textContent = name;
        toast(`Saved. Hello, ${name}`);
      } catch (err) {
        toast(mapAuthError(err), { type: 'error' });
      } finally {
        btn.disabled = false;
      }
    });

    $('#resendVerifyBtn', container)?.addEventListener('click', async () => {
      try {
        await resendVerificationEmail();
        toast('Verification email sent. Check your inbox.', { type: 'success' });
      } catch (err) {
        toast(mapAuthError(err), { type: 'error' });
      }
    });

    $('#checkVerifyBtn', container)?.addEventListener('click', async () => {
      try {
        const refreshed = await refreshAuthUser();
        if (refreshed?.emailVerified) {
          toast('Email verified!', { type: 'success' });
          location.hash = '#/settings';
          window.dispatchEvent(new HashChangeEvent('hashchange'));
        } else {
          toast('Not verified yet. Open the link in your email first.', { type: 'info' });
        }
      } catch (err) {
        toast(mapAuthError(err), { type: 'error' });
      }
    });

    $('#sendResetBtn', container)?.addEventListener('click', async () => {
      if (!userEmail) return;
      try {
        await sendPasswordReset(userEmail);
        toast(`Password reset link sent to ${userEmail}`, { type: 'success' });
      } catch (err) {
        toast(mapAuthError(err), { type: 'error' });
      }
    });

    $('#settingsLogoutBtn', container).addEventListener('click', async () => {
      try {
        await logoutUser();
        toast('Signed out successfully', { type: 'info' });
        location.hash = '#/login';
      } catch (err) {
        toast(mapAuthError(err), { type: 'error' });
      }
    });

    $('#motionToggle', container).addEventListener('change', (event) => {
      updateSettings({ reduceMotion: event.target.checked });
      toast(event.target.checked ? 'Animations reduced' : 'Animations restored', { type: 'info' });
    });

    $('#collapseToggle', container).addEventListener('change', (event) => {
      updateSettings({ sidebarCollapsed: event.target.checked });
    });

    $('#testApi', container).addEventListener('click', () => refreshDiagnostics({ force: true, showToast: true }));

    $('#resetBtn', container).addEventListener('click', async () => {
      const ok = await confirmModal({
        title: 'Reset your workspace data?',
        message: 'This deletes your notebooks, uploaded PDF metadata, conversations, flashcards, quiz scores, tasks, and exam history from your Firebase account. Your login account stays intact.',
        confirmLabel: 'Reset workspace',
        danger: true,
      });
      if (!ok) return;
      forgetAllLocalFiles();
      await resetAll();
      toast('Workspace data reset');
      location.hash = '#/overview';
    });

    return () => {
      unmountSwitch();
      offProvider();
    };
  },
};
