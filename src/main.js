import 'katex/dist/katex.min.css';

import { mountSidebar, setActiveNav, closeDrawer } from './components/sidebar.js';
import { mountTopbar, setTopbarPage } from './components/topbar.js';
import { skeletonPage } from './components/skeleton.js';
import { mountChatWidget } from './components/chat-widget.js';
import { forgetAllLocalFiles } from './components/doc-viewer.js';
import { getSettings, hydrateUserWorkspace, clearUserSessionState } from './data/store.js';
import { on } from './utils/events.js';
import { wait } from './utils/dom.js';

import dashboard from './pages/dashboard.js';
import library from './pages/library.js';
import resources from './pages/resources.js';
import assistant from './pages/assistant.js';
import flashcards from './pages/flashcards.js';
import planner from './pages/planner.js';
import quizzes from './pages/quizzes.js';
import examStudio from './pages/exam-studio.js';
import settings from './pages/settings.js';
import { loginPage, signupPage, forgotPasswordPage } from './pages/auth.js';
import { initAuthListener, isAuthenticated, isAuthReady } from './services/auth.js';

// Each page is { id, title, skeleton, mount(container) -> optional cleanup function }.
const PAGES = [
  dashboard,
  library,
  resources,
  assistant,
  flashcards,
  planner,
  quizzes,
  examStudio,
  settings,
  loginPage,
  signupPage,
  forgotPasswordPage,
];
const ROUTES = Object.fromEntries(PAGES.map((page) => [page.id, page]));
const AUTH_ROUTES = new Set(['login', 'signup', 'forgot-password']);
const DEFAULT_ROUTE = 'overview';

const app = document.getElementById('app');
const main = document.getElementById('main');

let cleanup = null;
let firstLoad = true;
let navigation = 0;
let activeUid = null;

function currentRouteId() {
  const raw = location.hash.replace(/^#\/?/, '').split('?')[0];
  const authed = isAuthenticated();
  if (!ROUTES[raw]) {
    const fallback = authed ? DEFAULT_ROUTE : 'login';
    history.replaceState(null, '', `#/${fallback}`);
    return fallback;
  }
  if (!authed && !AUTH_ROUTES.has(raw)) {
    history.replaceState(null, '', '#/login');
    return 'login';
  }
  if (authed && AUTH_ROUTES.has(raw)) {
    history.replaceState(null, '', `#/${DEFAULT_ROUTE}`);
    return DEFAULT_ROUTE;
  }
  return raw;
}

async function navigate() {
  if (!isAuthReady()) return;

  const id = currentRouteId();
  const page = ROUTES[id];
  const ticket = ++navigation;
  const isAuth = Boolean(page.isAuth);

  if (typeof cleanup === 'function') cleanup();
  cleanup = null;

  app.classList.toggle('is-auth', isAuth);
  document.body.classList.toggle('is-auth', isAuth);

  if (!isAuth) {
    setActiveNav(id);
    setTopbarPage(page);
  }
  document.title = `${page.title} - MINDORA AI`;
  closeDrawer();

  if (firstLoad && !isAuth) {
    main.innerHTML = skeletonPage(page.skeleton);
    await wait(260);
    if (ticket !== navigation) return; // user navigated again while loading
  }
  firstLoad = false;

  const wrapper = document.createElement('div');
  wrapper.className = 'page page--enter';
  main.replaceChildren(wrapper);
  cleanup = page.mount(wrapper) ?? null;
  window.scrollTo({ top: 0 });
}

function applyMotionPreference({ reduceMotion }) {
  document.documentElement.classList.toggle('reduce-motion', Boolean(reduceMotion));
}

function setupShortcuts() {
  document.addEventListener('keydown', (event) => {
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName);
    if (
      event.key === '/' &&
      !typing &&
      !document.body.classList.contains('has-modal') &&
      !document.body.classList.contains('is-auth')
    ) {
      event.preventDefault();
      document.getElementById('globalSearch')?.focus();
    }
    if (event.key === 'Escape') closeDrawer();
  });
}

function init() {
  mountSidebar(document.getElementById('sidebar'), app, document.getElementById('sidebarBackdrop'));
  mountTopbar(document.getElementById('topbar'));
  mountChatWidget(document.getElementById('widgetRoot')); // brain button: on every page
  applyMotionPreference(getSettings());
  on('settings', applyMotionPreference);
  setupShortcuts();

  // Show minimal loading state while Firebase restores any persisted session
  app.classList.add('is-auth');
  document.body.classList.add('is-auth');
  main.innerHTML = `
    <section class="auth-shell" aria-live="polite" aria-busy="true">
      <div class="auth-card glass" style="max-width:360px;margin:16vh auto;text-align:center;padding:32px;">
        <p class="auth-brand__name" style="margin-bottom:8px;">MINDORA AI</p>
        <p class="muted small">Checking your session...</p>
      </div>
    </section>`;

  window.addEventListener('hashchange', navigate);

  initAuthListener(async (user) => {
    const nextUid = user?.uid ?? null;
    if (nextUid && nextUid !== activeUid) {
      activeUid = nextUid;
      await hydrateUserWorkspace(nextUid, user);
    } else if (!nextUid && activeUid) {
      activeUid = null;
      forgetAllLocalFiles();
      clearUserSessionState();
    } else if (!nextUid && !activeUid) {
      clearUserSessionState();
    }

    if (!location.hash) {
      history.replaceState(null, '', `#/${nextUid ? DEFAULT_ROUTE : 'login'}`);
    }
    navigate();
  });
}

init();
