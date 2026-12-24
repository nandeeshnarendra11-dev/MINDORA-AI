import { NAV_ITEMS } from '../config.js';
import { icon } from '../utils/icons.js';
import { escapeHtml, $, $$ } from '../utils/dom.js';
import { initials } from '../utils/format.js';
import { getSettings, updateSettings } from '../data/store.js';
import { on } from '../utils/events.js';

const logoMark = () => `
  <span class="brand__mark" aria-hidden="true">
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6l4 12 5-9 5 9 4-12"/></svg>
  </span>`;

let appEl;

export function openDrawer() {
  appEl.classList.add('drawer-open');
}

export function closeDrawer() {
  appEl.classList.remove('drawer-open');
}

export function setActiveNav(routeId) {
  $$('.nav-link').forEach((link) => {
    if (link.dataset.route === routeId) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

function renderProfile() {
  const { name } = getSettings();
  $('#sbAvatar').textContent = initials(name);
  $('#sbName').textContent = name || 'Student';
}

export function mountSidebar(root, app, backdrop) {
  appEl = app;
  root.innerHTML = `
    <div class="sidebar__brand">
      <a class="brand" href="#/overview" aria-label="WEISS OS, go to overview">
        ${logoMark()}
        <span class="brand__text"><span class="brand__name">WEISS OS</span><span class="brand__tag">Study and knowledge</span></span>
      </a>
      <button type="button" class="btn btn--icon btn--ghost sidebar__close" id="drawerClose" aria-label="Close navigation">${icon('x', 20)}</button>
    </div>

    <nav class="nav" aria-label="Main">
      <ul>
        ${NAV_ITEMS.map(
          (item) => `
          <li>
            <a class="nav-link" href="#/${item.id}" data-route="${item.id}" data-label="${escapeHtml(item.label)}">
              ${icon(item.icon, 20)}<span class="nav-link__label">${escapeHtml(item.label)}</span>
            </a>
          </li>`,
        ).join('')}
      </ul>
    </nav>

    <div class="sidebar__footer">
      <button type="button" class="nav-link nav-link--button" id="collapseBtn" aria-expanded="true" data-label="Collapse sidebar">
        ${icon('panelLeft', 20)}<span class="nav-link__label" id="collapseLabel">Collapse sidebar</span>
      </button>
      <div class="profile-card">
        <span class="avatar" id="sbAvatar"></span>
        <div class="profile-card__text">
          <p class="profile-card__name" id="sbName"></p>
          <p class="profile-card__role">Student</p>
        </div>
        <a class="btn btn--icon btn--ghost profile-card__settings" href="#/settings" aria-label="Open settings">${icon('settings', 18)}</a>
      </div>
    </div>`;

  const collapseBtn = $('#collapseBtn', root);
  const applyCollapsed = (collapsed) => {
    app.classList.toggle('is-collapsed', collapsed);
    collapseBtn.setAttribute('aria-expanded', String(!collapsed));
    $('#collapseLabel', root).textContent = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
    collapseBtn.dataset.label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  };

  applyCollapsed(getSettings().sidebarCollapsed);
  renderProfile();

  collapseBtn.addEventListener('click', () => {
    const next = !app.classList.contains('is-collapsed');
    applyCollapsed(next);
    updateSettings({ sidebarCollapsed: next });
  });
  $('#drawerClose', root).addEventListener('click', closeDrawer);
  backdrop.addEventListener('click', closeDrawer);
  root.addEventListener('click', (event) => {
    if (event.target.closest('a[href^="#/"]')) closeDrawer();
  });
  on('settings', (settings) => {
    renderProfile();
    applyCollapsed(settings.sidebarCollapsed);
  });
}
