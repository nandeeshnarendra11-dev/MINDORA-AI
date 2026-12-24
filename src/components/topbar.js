import { icon } from '../utils/icons.js';
import { escapeHtml, $, $$ } from '../utils/dom.js';
import { initials, diffInDays } from '../utils/format.js';
import {
  getSettings,
  updateSettings,
  getTasks,
  getNotificationsRead,
  setNotificationsRead,
  getActiveNotebook,
  getAiProvider,
} from '../data/store.js';
import { on, emit, ui } from '../utils/events.js';
import { openModal } from './modal.js';
import { openTaskModal } from './task-modal.js';
import { openCardModal } from './card-modal.js';
import { openNotebookModal } from './notebook-modal.js';
import { openDrawer } from './sidebar.js';
import { toast } from './toast.js';
import { getCurrentUser, logoutUser } from '../services/auth.js';
import { mountAiSelector } from '../services/ai-provider.js';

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
  const activeEngine = getAiProvider() === 'weiss' ? 'MINDORA AI' : 'Gemini AI';
  items.push({ icon: 'sparkles', tone: 'info', title: `${activeEngine} is active`, text: 'Upload PDFs to ask page-cited questions and generate quizzes or studio outputs.' });
  return items;
}

function openHelp() {
  openModal({
    title: 'Help and shortcuts',
    body: `
      <p class="modal__text">MINDORA AI stores your documents, tasks, flashcards, and scores in this browser, and powers MINDORA AI chat, quizzes, and studio tools via the server.</p>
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
  const user = getCurrentUser();
  const displayName = user?.fullName || name || 'Student';

  root.innerHTML = `
    <div class="topbar__left">
      <button type="button" class="btn btn--icon btn--ghost topbar__menu" id="menuBtn" aria-label="Open navigation">${icon('menu', 22)}</button>
      <div class="topbar__titles">
        <nav class="crumbs" aria-label="Breadcrumb">
          <ol><li>MINDORA AI</li><li id="crumbCurrent" aria-current="page"></li></ol>
        </nav>
        <p class="topbar__title" id="topTitle"></p>
      </div>
    </div>

    <form class="search" id="searchForm" role="search">
      <label class="sr-only" for="globalSearch">Search documents</label>
      <span class="search__icon">${icon('search', 18)}</span>
      <input id="globalSearch" type="search" placeholder="Search notebooks, documents and tags" autocomplete="off" />
      <kbd class="search__kbd" aria-hidden="true">/</kbd>
    </form>

    <div class="topbar__actions">
      <div class="topbar__ai-switch" id="topbarAiSwitch"></div>
      <button type="button" class="btn btn--icon btn--ghost" id="helpBtn" aria-label="Help and shortcuts">${icon('help', 20)}</button>

      <div class="pop-wrap">
        <button type="button" class="btn btn--icon btn--ghost" id="bellBtn" aria-label="Notifications" aria-expanded="false" aria-haspopup="true">
          ${icon('bell', 20)}<span class="dot-badge" id="bellDot" hidden></span>
        </button>
        <div class="popover popover--wide glass" id="bellPanel"></div>
      </div>

      <div class="pop-wrap">
        <button type="button" class="avatar avatar--link profile-trigger" id="profileBtn" aria-label="Profile menu" aria-expanded="false" aria-haspopup="true">${escapeHtml(initials(displayName))}</button>
        <div class="popover popover--profile glass" id="profilePanel"></div>
      </div>

      <div class="pop-wrap">
        <button type="button" class="btn btn--primary" id="newBtn" aria-expanded="false" aria-haspopup="true">
          ${icon('plus', 18)}<span class="btn__text">New</span>
        </button>
        <div class="popover glass" id="newPanel">
          <button type="button" class="popover__item" data-new="notebook">${icon('notebook', 18)}New notebook</button>
          <button type="button" class="popover__item" data-new="upload">${icon('upload', 18)}Upload PDF</button>
          <button type="button" class="popover__item" data-new="task">${icon('calendar', 18)}New task</button>
          <button type="button" class="popover__item" data-new="card">${icon('layers', 18)}New flashcard</button>
          <button type="button" class="popover__item" data-new="ask" id="newAskBtn">${icon('sparkles', 18)}<span>Ask ${getAiProvider() === 'weiss' ? 'MINDORA AI' : 'Gemini AI'}</span></button>
        </div>
      </div>
    </div>`;

  const search = $('#globalSearch', root);
  const bellBtn = $('#bellBtn', root);
  const bellPanel = $('#bellPanel', root);
  const profileBtn = $('#profileBtn', root);
  const profilePanel = $('#profilePanel', root);
  const newBtn = $('#newBtn', root);
  const newPanel = $('#newPanel', root);

  const refreshBell = () => {
    $('#bellDot', root).hidden = getNotificationsRead();
  };

  const renderAvatarContent = (el, label, photoURL) => {
    const safePhoto = photoURL && /^https:\/\//i.test(photoURL) ? photoURL : null;
    if (safePhoto) {
      el.innerHTML = `<img src="${escapeHtml(safePhoto)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:inherit;" referrerpolicy="no-referrer" />`;
    } else {
      el.textContent = initials(label);
    }
  };

  const refreshAvatar = () => {
    const s = getSettings();
    const u = getCurrentUser();
    const label = u?.fullName || s.name || 'Student';
    renderAvatarContent(profileBtn, label, u?.photoURL);
  };

  function renderProfilePanel() {
    const s = getSettings();
    const u = getCurrentUser();
    const label = u?.fullName || s.name || 'Student';
    const email = u?.email || '';
    const providerLabel = u?.authProvider === 'google.com' ? 'Google Account' : 'Email Account';
    const safePhoto = u?.photoURL && /^https:\/\//i.test(u.photoURL) ? u.photoURL : null;
    const avatarHtml = safePhoto
      ? `<span class="avatar"><img src="${escapeHtml(safePhoto)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:inherit;" referrerpolicy="no-referrer" /></span>`
      : `<span class="avatar">${escapeHtml(initials(label))}</span>`;
    profilePanel.innerHTML = `
      <div class="profile-pop__head">
        ${avatarHtml}
        <div class="profile-pop__meta">
          <p class="profile-pop__name">${escapeHtml(label)}</p>
          <p class="profile-pop__email">${escapeHtml(email)}</p>
          <span class="badge ${u?.emailVerified || u?.authProvider === 'google.com' ? 'badge--live' : 'badge--local'}">${escapeHtml(providerLabel)}</span>
        </div>
      </div>
      <div class="profile-pop__sep"></div>
      <button type="button" class="popover__item" data-profile-action="settings">${icon('user', 17)}Profile &amp; Account Settings</button>
      <button type="button" class="popover__item" data-profile-action="motion">${icon('activity', 17)}${s.reduceMotion ? 'Restore animations' : 'Reduce motion'}</button>
      <div class="profile-pop__sep"></div>
      <button type="button" class="popover__item popover__item--danger" data-profile-action="logout">${icon('logOut', 17)}Log out</button>`;
  }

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
  profileBtn.addEventListener('click', () => {
    renderProfilePanel();
    togglePopover(profileBtn, profilePanel);
  });
  newBtn.addEventListener('click', () => togglePopover(newBtn, newPanel));
  $('#menuBtn', root).addEventListener('click', openDrawer);
  $('#helpBtn', root).addEventListener('click', openHelp);

  profilePanel.addEventListener('click', (event) => {
    const item = event.target.closest('[data-profile-action]');
    if (!item) return;
    closeAllPopovers();
    const action = item.dataset.profileAction;
    if (action === 'settings') {
      location.hash = '#/settings';
    } else if (action === 'motion') {
      const next = !getSettings().reduceMotion;
      updateSettings({ reduceMotion: next });
      toast(next ? 'Animations reduced' : 'Animations restored', { type: 'info' });
    } else if (action === 'logout') {
      logoutUser()
        .then(() => {
          toast('Signed out successfully', { type: 'info' });
          location.hash = '#/login';
        })
        .catch(() => {
          toast('Could not sign out right now. Please try again.', { type: 'error' });
        });
    }
  });

  newPanel.addEventListener('click', (event) => {
    const item = event.target.closest('[data-new]');
    if (!item) return;
    closeAllPopovers();
    const action = item.dataset.new;
    if (action === 'notebook') openNotebookModal();
    if (action === 'task') openTaskModal();
    if (action === 'card') openCardModal();
    if (action === 'upload') {
      ui.focusUpload = true;
      if (location.hash === '#/library') emit('focus:upload');
      else location.hash = '#/library';
    }
    if (action === 'ask') location.hash = '#/assistant';
  });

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

  on('settings', refreshAvatar);
  on('auth:changed', refreshAvatar);
  on('ai-provider:changed', () => {
    const askLabel = $('#newAskBtn span', root);
    if (askLabel) askLabel.textContent = `Ask ${getAiProvider() === 'weiss' ? 'MINDORA AI' : 'Gemini AI'}`;
  });
  on('data:changed', () => {
    refreshBell();
    if (location.hash.startsWith('#/assistant')) {
      const nb = getActiveNotebook();
      if (nb) {
        $('#crumbCurrent').textContent = 'Study Workspace';
        $('#topTitle').textContent = nb.title;
      }
    }
  });

  document.addEventListener('click', (event) => {
    if (!event.target.closest('.pop-wrap')) closeAllPopovers();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeAllPopovers();
  });

  mountAiSelector($('#topbarAiSwitch', root), { compact: true, showDetails: false });
  refreshBell();
}

export function setTopbarPage(page) {
  if (page.id === 'assistant') {
    const nb = getActiveNotebook();
    $('#crumbCurrent').textContent = 'Study Workspace';
    $('#topTitle').textContent = nb ? nb.title : page.title;
    return;
  }
  $('#crumbCurrent').textContent = page.title;
  $('#topTitle').textContent = page.title;
}
