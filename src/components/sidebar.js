import { NAV_ITEMS } from '../config.js';
import { icon, weissNotebookSymbol } from '../utils/icons.js';
import { escapeHtml, $, $$ } from '../utils/dom.js';
import { initials, plural } from '../utils/format.js';
import {
  getSettings,
  updateSettings,
  getNotebooks,
  getActiveNotebookId,
  getNotebookDocs,
  setActiveNotebookId,
} from '../data/store.js';
import { openNotebookModal } from './notebook-modal.js';
import { on } from '../utils/events.js';
import { getCurrentUser } from '../services/auth.js';

let appEl;
let currentRoute = 'overview';

export function openDrawer() {
  appEl?.classList.add('drawer-open');
}

export function closeDrawer() {
  appEl?.classList.remove('drawer-open');
}

export function setActiveNav(routeId) {
  currentRoute = routeId;
  $$('.nav-link').forEach((link) => {
    if (link.dataset.route === routeId) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  $$('.sb-nb').forEach((btn) => {
    const active = routeId === 'assistant' && btn.dataset.sbNb === getActiveNotebookId();
    btn.classList.toggle('is-active', active);
    if (active) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute('aria-current');
  });
}

function renderProfile() {
  const { name } = getSettings();
  const user = getCurrentUser();
  const displayName = user?.fullName || name || 'Student';
  const avatar = $('#sbAvatar');
  const sbName = $('#sbName');
  const sbRole = $('#sbRole');
  if (avatar) {
    const safePhoto = user?.photoURL && /^https:\/\//i.test(user.photoURL) ? user.photoURL : null;
    if (safePhoto) {
      avatar.innerHTML = `<img src="${escapeHtml(safePhoto)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:inherit;" referrerpolicy="no-referrer" />`;
    } else {
      avatar.textContent = initials(displayName);
    }
  }
  if (sbName) sbName.textContent = displayName;
  if (sbRole) {
    if (!user) sbRole.textContent = 'Signed out';
    else sbRole.textContent = user.authProvider === 'google.com' ? 'Google Account' : user.email;
  }
}

export function mountSidebar(root, app, backdrop) {
  appEl = app;
  let nbQuery = '';
  let nbFilter = 'all'; // 'all' | 'recent'

  root.innerHTML = `
    <div class="sidebar__brand">
      <a class="brand" href="#/overview" aria-label="MINDORA AI, go to overview">
        <span class="brand__mark brand__mark--notebook" aria-hidden="true">${weissNotebookSymbol(34)}</span>
        <span class="brand__text"><span class="brand__name">MINDORA AI</span><span class="brand__tag">Study and knowledge</span></span>
      </a>
      <button type="button" class="btn btn--icon btn--ghost sidebar__close" id="drawerClose" aria-label="Close navigation">${icon('x', 20)}</button>
    </div>

    <div class="sidebar__cta">
      <button type="button" class="btn btn--primary sidebar__new-nb" id="sbNewNotebook" data-label="New Notebook">
        ${icon('plus', 18)}<span class="nav-link__label">New Notebook</span>
      </button>
    </div>

    <div class="sb-notebooks">
      <div class="sb-section-head">
        <span class="sb-section-label">Notebooks</span>
        <div class="sb-filter-tabs" role="group" aria-label="Filter notebooks">
          <button type="button" class="sb-filter-tab" data-sb-filter="all" aria-pressed="true">All</button>
          <button type="button" class="sb-filter-tab" data-sb-filter="recent" aria-pressed="false">Recent</button>
        </div>
      </div>

      <div class="sb-search">
        <span class="sb-search__icon">${icon('search', 14)}</span>
        <label class="sr-only" for="sbNbSearch">Search notebooks</label>
        <input id="sbNbSearch" type="search" placeholder="Filter notebooks..." autocomplete="off" />
      </div>

      <ul class="sb-nb-list" id="sbNbList" aria-label="Notebook library"></ul>
    </div>

    <nav class="nav" aria-label="Main">
      <p class="sb-section-label sb-nav-label">Workspace</p>
      <ul>
        ${NAV_ITEMS.filter((item) => item.id !== 'settings')
          .map(
            (item) => `
          <li>
            <a class="nav-link" href="#/${item.id}" data-route="${item.id}" data-label="${escapeHtml(item.label)}">
              ${icon(item.icon, 19)}<span class="nav-link__label">${escapeHtml(item.label)}</span>
            </a>
          </li>`,
          )
          .join('')}
      </ul>
    </nav>

    <div class="sidebar__footer">
      <button type="button" class="nav-link nav-link--button" id="collapseBtn" aria-expanded="true" data-label="Collapse sidebar">
        ${icon('panelLeft', 19)}<span class="nav-link__label" id="collapseLabel">Collapse sidebar</span>
      </button>
      <div class="profile-card">
        <span class="avatar" id="sbAvatar"></span>
        <div class="profile-card__text">
          <p class="profile-card__name" id="sbName"></p>
          <p class="profile-card__role" id="sbRole">Account</p>
        </div>
        <a class="btn btn--icon btn--ghost profile-card__settings" href="#/settings" data-route="settings" aria-label="Open settings">${icon('settings', 18)}</a>
      </div>
    </div>`;

  const collapseBtn = $('#collapseBtn', root);
  const searchInput = $('#sbNbSearch', root);
  const nbListEl = $('#sbNbList', root);

  const renderNotebooks = () => {
    const activeId = getActiveNotebookId();
    const q = nbQuery.trim().toLowerCase();
    let list = [...getNotebooks()];

    if (nbFilter === 'recent') {
      list.sort((a, b) => (b.lastAccessedAt || b.updatedAt || 0) - (a.lastAccessedAt || a.updatedAt || 0));
      list = list.slice(0, 5);
    } else {
      list.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.lastAccessedAt || b.updatedAt || 0) - (a.lastAccessedAt || a.updatedAt || 0));
    }

    if (q) {
      list = list.filter(
        (n) =>
          n.title.toLowerCase().includes(q) ||
          (n.description || '').toLowerCase().includes(q) ||
          (n.subject || '').toLowerCase().includes(q) ||
          (n.tags || []).some((t) => t.toLowerCase().includes(q)),
      );
    }

    if (!list.length) {
      nbListEl.innerHTML = `<li class="sb-nb-empty">${q ? 'No matching notebooks' : 'No notebooks yet'}</li>`;
      return;
    }

    nbListEl.innerHTML = list
      .map((nb) => {
        const count = getNotebookDocs(nb.id).length;
        const active = currentRoute === 'assistant' && nb.id === activeId;
        const title = escapeHtml(nb.title);
        return `
          <li>
            <button type="button" class="sb-nb ${active ? 'is-active' : ''}" data-sb-nb="${escapeHtml(nb.id)}" data-label="${title}" ${active ? 'aria-current="true"' : ''}>
              <span class="sb-nb__icon">${weissNotebookSymbol(22)}</span>
              <span class="sb-nb__text">
                <span class="sb-nb__title">${title}</span>
                <span class="sb-nb__count">${plural(count, 'source')}</span>
              </span>
              ${nb.pinned ? `<span class="sb-nb__pin" aria-hidden="true">${icon('pin', 12)}</span>` : ''}
            </button>
          </li>`;
      })
      .join('');
  };

  const applyCollapsed = (collapsed) => {
    app.classList.toggle('is-collapsed', collapsed);
    collapseBtn.setAttribute('aria-expanded', String(!collapsed));
    $('#collapseLabel', root).textContent = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
    collapseBtn.dataset.label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  };

  applyCollapsed(getSettings().sidebarCollapsed);
  renderProfile();
  renderNotebooks();

  $('#sbNewNotebook', root).addEventListener('click', () => {
    closeDrawer();
    openNotebookModal();
  });

  searchInput.addEventListener('input', () => {
    nbQuery = searchInput.value;
    renderNotebooks();
  });

  root.addEventListener('click', (event) => {
    const filterBtn = event.target.closest('[data-sb-filter]');
    if (filterBtn) {
      nbFilter = filterBtn.dataset.sbFilter;
      $$('[data-sb-filter]', root).forEach((b) => b.setAttribute('aria-pressed', String(b === filterBtn)));
      renderNotebooks();
      return;
    }

    const nbBtn = event.target.closest('[data-sb-nb]');
    if (nbBtn) {
      const id = nbBtn.dataset.sbNb;
      setActiveNotebookId(id, { touch: true });
      closeDrawer();
      if (location.hash !== '#/assistant') location.hash = '#/assistant';
      renderNotebooks();
      return;
    }

    if (event.target.closest('a[href^="#/"]')) closeDrawer();
  });

  collapseBtn.addEventListener('click', () => {
    const next = !app.classList.contains('is-collapsed');
    applyCollapsed(next);
    updateSettings({ sidebarCollapsed: next });
  });
  $('#drawerClose', root).addEventListener('click', closeDrawer);
  backdrop.addEventListener('click', closeDrawer);

  on('settings', (settings) => {
    renderProfile();
    applyCollapsed(settings.sidebarCollapsed);
  });
  on('auth:changed', renderProfile);
  on('data:changed', renderNotebooks);
}
