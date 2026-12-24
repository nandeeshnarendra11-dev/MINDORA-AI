import './styles/base.css';
import './styles/layout.css';
import './styles/components.css';
import './styles/pages.css';
import './styles/animations.css';

import { mountSidebar, setActiveNav, closeDrawer } from './components/sidebar.js';
import { mountTopbar, setTopbarPage } from './components/topbar.js';
import { skeletonPage } from './components/skeleton.js';
import { mountChatWidget } from './components/chat-widget.js';
import { getSettings } from './data/store.js';
import { on } from './utils/events.js';
import { wait } from './utils/dom.js';

import dashboard from './pages/dashboard.js';
import library from './pages/library.js';
import assistant from './pages/assistant.js';
import flashcards from './pages/flashcards.js';
import planner from './pages/planner.js';
import quizzes from './pages/quizzes.js';
import settings from './pages/settings.js';

// Each page is { id, title, skeleton, mount(container) -> optional cleanup function }.
const PAGES = [dashboard, library, assistant, flashcards, planner, quizzes, settings];
const ROUTES = Object.fromEntries(PAGES.map((page) => [page.id, page]));
const DEFAULT_ROUTE = 'overview';

const app = document.getElementById('app');
const main = document.getElementById('main');

let cleanup = null;
let firstLoad = true;
let navigation = 0;

function currentRouteId() {
  const id = location.hash.replace(/^#\/?/, '').split('?')[0];
  return ROUTES[id] ? id : DEFAULT_ROUTE;
}

async function navigate() {
  const id = currentRouteId();
  const page = ROUTES[id];
  const ticket = ++navigation;

  if (typeof cleanup === 'function') cleanup();
  cleanup = null;

  setActiveNav(id);
  setTopbarPage(page);
  document.title = `${page.title} - WEISS OS`;
  closeDrawer();

  if (firstLoad) {
    main.innerHTML = skeletonPage(page.skeleton);
    await wait(450);
    if (ticket !== navigation) return; // user navigated again while loading
    firstLoad = false;
  }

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
    if (event.key === '/' && !typing && !document.body.classList.contains('has-modal')) {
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

  window.addEventListener('hashchange', navigate);
  if (!location.hash) history.replaceState(null, '', `#/${DEFAULT_ROUTE}`);
  navigate();
}

init();
