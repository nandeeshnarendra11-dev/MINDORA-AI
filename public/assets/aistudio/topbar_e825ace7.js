import { icon } from '../utils/icons.js';
import { escapeHtml, $, $$ } from '../utils/dom.js';
import { initials, diffInDays } from '../utils/format.js';
import { getSettings, getTasks, getNotificationsRead, setNotificationsRead } from '../data/store.js';
import { on, emit, ui } from '../utils/events.js';
import { openModal } from './modal.js';
import { openTaskModal } from './task-modal.js';
import { openCardModal } from './card-modal.js';
import { openDrawer } from './sidebar.js';

function closeAllPopovers() {
  $$('.popover.is-open').forEach((panel) => {
    panel.classList.remove('is-open');
    panel.previousElementSibling?.setAttribute('aria-expanded', 'false');
  });
}

function togglePopover(trigger, panel) {
  const willOpen = !panel.classList.contains('is-open');
  closeAllPopovers();
  if (willOpen) {
    panel.classList.add('is-open');
    trigger.setAttribute('aria-expanded', 'true');
  }
}

function notificationItems() {
  const items = getTasks()
    .filter((t) => !t.done)
    .map((task) => ({ task, days: diffInDays(task.due) }))
    .filter(({ days }) => days <= 2)
    .sort((a, b) => a.days - b.days)
    .slice(0, 4)
    .map(({ task, days }) => ({
      icon: days < 0 ? 'alert' : 'clock',
      tone: days < 0 ? 'danger' : 'info',
      title: task.title,
      text: days < 0 ? `${-days} ${-days === 1 ? 'day' : 'days'} overdue` : days === 0 ? 'Due today' : days === 1 ? 'Due tomorrow' : 'Due in 2 days',
    }));
  items.push({ icon: 'info', tone: 'info', title: 'Demo mode is on', text: 'The assistant returns sample answers until the backend is connected.' });
  return items;
}

function openHelp() {
  openModal({
    title: 'Help and shortcuts',
    body: `
      <p class="modal__text">WEISS OS is a frontend demo. Sample content is clearly labelled, and everything you create is saved only in this browser.</p>
      <dl class="shortcut-list">
        <div><dt><kbd>/</kbd></dt><dd>Focus the search box</dd></div>
        <div><dt><kbd>Esc</kbd></dt><dd>Close dialogs and menus</dd></div>
        <div><dt><kbd>Space</kbd></dt><dd>Flip the current flashcard</dd></div>
        <div><dt><kbd>&larr;</kbd> <kbd>&rarr;</kbd></dt><dd>Previous or next flashcard</dd></div>
      </dl>`,
    footer: '<button type="button" class="btn btn--primary" data-close>Got it</button>',
  });
}

export function mountTopbar(root) {
  const { name } = getSettings();
  root.innerHTML = `
    <div class="topbar__left">
      <button type="button" class="btn btn--icon btn--ghost topbar__menu" id="menuBtn" aria-label="Open navigation">${icon('menu', 22)}</button>
      <div class="topbar__titles">
        <nav class="crumbs" aria-label="Breadcrumb">
          <ol><li>WEISS OS</li><li id="crumbCurrent" aria-current="page"></li></ol>
        </nav>
        <p class="topbar__title" id="topTitle"></p>
      </div>
    </div>

    <form class="search" id="searchForm" role="search">
      <label class="sr-only" for="globalSearch">Search documents</label>
      <span class="search__icon">${icon('search', 18)}</span>
      <input id="globalSearch" type="search" placeholder="Search documents, subjects and tags" autocomplete="off" />
      <kbd class="search__kbd" aria-hidden="true">/</kbd>
    </form>

    <div class="topbar__actions">
      <button type="button" class="btn btn--icon btn--ghost" id="helpBtn" aria-label="Help and shortcuts">${icon('help', 20)}</button>

      <div class="pop-wrap">
        <button type="button" class="btn btn--icon btn--ghost" id="bellBtn" aria-label="Notifications" aria-expanded="false" aria-haspopup="true">
          ${icon('bell', 20)}<span class="dot-badge" id="bellDot" hidden></span>
        </button>
        <div class="popover popover--wide glass" id="bellPanel"></div>
      </div>

      <a class="avatar avatar--link" id="topAvatar" href="#/settings" aria-label="Profile and settings">${escapeHtml(initials(name))}</a>

      <div class="pop-wrap">
        <button type="button" class="btn btn--primary" id="newBtn" aria-expanded="false" aria-haspopup="true">
          ${icon('plus', 18)}<span class="btn__text">New</span>
        </button>
        <div class="popover glass" id="newPanel">
          <button type="button" class="popover__item" data-new="task">${icon('calendar', 18)}New task</button>
          <button type="button" class="popover__item" data-new="card">${icon('layers', 18)}New flashcard</button>
          <button type="button" class="popover__item" data-new="upload">${icon('upload', 18)}Upload document</button>
          <button type="button" class="popover__item" data-new="ask">${icon('sparkles', 18)}Ask WEISS AI</button>
        </div>
      </div>
    </div>`;

  const search = $('#globalSearch', root);
  const bellBtn = $('#bellBtn', root);
  const bellPanel = $('#bellPanel', root);
  const newBtn = $('#newBtn', root);
  const newPanel = $('#newPanel', root);

  const refreshBell = () => {
    $('#bellDot', root).hidden = getNotificationsRead();
  };

  function renderBell() {
    const items = notificationItems();
    bellPanel.innerHTML = `
      <div class="popover__head">
        <p class="popover__title">Notifications</p>
        <button type="button" class="link-btn" id="markRead">Mark all as read</button>
      </div>
      <ul class="notif-list">
        ${items
          .map(
            (n) => `
          <li class="notif notif--${n.tone}">
            <span class="notif__icon">${icon(n.icon, 18)}</span>
            <div><p class="notif__title">${escapeHtml(n.title)}</p><p class="notif__text">${escapeHtml(n.text)}</p></div>
          </li>`,
          )
          .join('')}
      </ul>`;
    $('#markRead', bellPanel).addEventListener('click', () => {
      setNotificationsRead(true);
      refreshBell();
    });
  }

  bellBtn.addEventListener('click', () => {
    renderBell();
    togglePopover(bellBtn, bellPanel);
  });
  newBtn.addEventListener('click', () => togglePopover(newBtn, newPanel));
  $('#menuBtn', root).addEventListener('click', openDrawer);
  $('#helpBtn', root).addEventListener('click', openHelp);

  newPanel.addEventListener('click', (event) => {
    const item = event.target.closest('[data-new]');
    if (!item) return;
    closeAllPopovers();
    const action = item.dataset.new;
    if (action === 'task') openTaskModal();
    if (action === 'card') openCardModal();
    if (action === 'upload') {
      ui.focusUpload = true;
      if (location.hash === '#/library') emit('focus:upload');
      else location.hash = '#/library';
    }
    if (action === 'ask') location.hash = '#/assistant';
  });

  // Search: typing filters the library live; Enter jumps to the library.
  search.addEventListener('input', () => {
    ui.searchQuery = search.value;
    emit('search', search.value);
  });
  $('#searchForm', root).addEventListener('submit', (event) => {
    event.preventDefault();
    if (location.hash !== '#/library') location.hash = '#/library';
  });
  on('search', (query) => {
    if (search.value !== query) search.value = query;
  });

  on('settings', ({ name: newName }) => {
    $('#topAvatar', root).textContent = initials(newName);
  });
  on('data:changed', refreshBell);

  document.addEventListener('click', (event) => {
    if (!event.target.closest('.pop-wrap')) closeAllPopovers();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeAllPopovers();
  });

  refreshBell();
}

export function setTopbarPage(page) {
  $('#crumbCurrent').textContent = page.title;
  $('#topTitle').textContent = page.title;
}
