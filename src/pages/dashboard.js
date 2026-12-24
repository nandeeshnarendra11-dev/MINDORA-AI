import { icon } from '../utils/icons.js';
import { escapeHtml, hydrateProgress, progressBar, $ } from '../utils/dom.js';
import { greeting, subjectChip, formatDue, diffInDays, timeAgo, plural } from '../utils/format.js';
import { statCard } from '../components/stat-card.js';
import { openDocument } from '../components/doc-viewer.js';
import { notebookCardHTML, wireNotebookCards } from '../components/notebook-card.js';
import { openNotebookModal } from '../components/notebook-modal.js';
import {
  getDocuments,
  getNotebooks,
  getActiveNotebookId,
  getTasks,
  getAllCards,
  getStats,
  getActivity,
  getSettings,
  toggleTask,
  getAiProvider,
} from '../data/store.js';
import { on, ui } from '../utils/events.js';

const ACTIVITY_ICONS = {
  upload: 'upload',
  flashcards: 'layers',
  task: 'checkCircle',
  session: 'clock',
  quiz: 'quiz',
  notebook: 'notebook',
};

function constellation() {
  return `
    <svg class="constellation" viewBox="0 0 360 260" role="img" aria-label="Diagram: your subjects connected around MINDORA AI">
      <defs>
        <linearGradient id="cLine" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#93C5FD"/><stop offset="1" stop-color="#2563EB"/>
        </linearGradient>
      </defs>
      <g class="constellation__lines" stroke="url(#cLine)" stroke-width="1.5" stroke-linecap="round">
        <line x1="180" y1="130" x2="76" y2="68"/><line x1="180" y1="130" x2="288" y2="58"/>
        <line x1="180" y1="130" x2="300" y2="196"/><line x1="180" y1="130" x2="62" y2="198"/>
        <line x1="76" y1="68" x2="62" y2="198" stroke-dasharray="3 6"/><line x1="288" y1="58" x2="300" y2="196" stroke-dasharray="3 6"/>
      </g>
      <circle class="constellation__pulse" cx="180" cy="130" r="38" fill="none" stroke="#2563EB" stroke-opacity=".25"/>
      <circle cx="180" cy="130" r="30" fill="#2563EB"/>
      <path d="M168 139v-17l12 12 12-12v17" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
      ${[
        [76, 68, 'Science'],
        [288, 58, 'Research'],
        [300, 196, 'Business'],
        [62, 198, 'Notes'],
      ]
        .map(
          ([x, y, label]) => `
        <circle cx="${x}" cy="${y}" r="20" fill="#fff" stroke="#BFDBFE" stroke-width="1.5"/>
        <circle cx="${x}" cy="${y}" r="6" fill="#3B82F6"/>
        <text x="${x}" y="${y + 36}" text-anchor="middle" class="constellation__label">${label}</text>`,
        )
        .join('')}
    </svg>`;
}

function heroSection() {
  const { name } = getSettings();
  const first = (name || '').trim().split(/\s+/)[0];
  return `
    <section class="hero glass glass--glow" aria-labelledby="heroTitle">
      <div class="hero__copy">
        <p class="hero__greeting">${greeting()}${first ? `, ${escapeHtml(first)}` : ''}</p>
        <h1 class="hero__title" id="heroTitle">Your knowledge, beautifully organized.</h1>
        <p class="hero__sub">Organize study notebooks, chat with your sources, and generate study tools in one workspace.</p>
        <div class="hero__actions">
          <a class="btn btn--primary btn--lg" href="#/assistant">${icon('sparkles', 18)}Open Study Workspace</a>
          <button type="button" class="btn btn--soft btn--lg" data-new-notebook>${icon('plus', 18)}New Notebook</button>
          <a class="btn btn--ghost btn--lg" href="#/library" data-focus-upload>${icon('upload', 18)}Upload PDF</a>
        </div>
        <p class="demo-note">${icon('info', 16)}Starter notebooks and documents live in this browser; ${getAiProvider() === 'weiss' ? 'MINDORA AI' : 'Gemini AI'} is active.</p>
      </div>
      <div class="hero__visual">${constellation()}</div>
    </section>`;
}

function statsSection() {
  const tasks = getTasks();
  const done = tasks.filter((t) => t.done).length;
  return `
    <section class="grid grid--stats" aria-label="Statistics">
      ${statCard({ iconName: 'notebook', label: 'Study Notebooks', value: String(getNotebooks().length), trend: '+1', note: 'active' })}
      ${statCard({ iconName: 'file', label: 'Total Documents', value: String(getDocuments().length), trend: '+3', note: 'this month' })}
      ${statCard({ iconName: 'layers', label: 'Flashcards Created', value: String(getAllCards().length), trend: '+8%', note: 'vs last week' })}
      ${statCard({ iconName: 'checkCircle', label: 'Tasks Completed', value: `${done}/${tasks.length}`, trend: `${getStats().sessions}`, note: 'sessions logged' })}
    </section>`;
}

function recentNotebooksSection() {
  const activeId = getActiveNotebookId();
  const notebooks = [...getNotebooks()]
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.lastAccessedAt || b.updatedAt || 0) - (a.lastAccessedAt || a.updatedAt || 0))
    .slice(0, 4);

  return `
    <section class="panel glass" aria-labelledby="recentNotebooksTitle">
      <div class="panel__head">
        <div>
          <h2 class="card-title" id="recentNotebooksTitle">Recent notebooks</h2>
          <p class="muted small">Jump back into a notebook with its sources and previous AI chat history preserved.</p>
        </div>
        <div class="nb-head-actions">
          <button type="button" class="btn btn--soft btn--sm" data-new-notebook>${icon('plus', 16)}New notebook</button>
          <a class="link-btn" href="#/library">View all</a>
        </div>
      </div>
      ${
        notebooks.length
          ? `<div class="nb-grid">${notebooks.map((nb) => notebookCardHTML(nb, { activeId })).join('')}</div>`
          : `<p class="muted">No notebooks yet. <button type="button" class="link-btn" data-new-notebook>Create your first notebook</button>.</p>`
      }
    </section>`;
}

function aiSection() {
  return `
    <section class="ai-card glass glass--glow" aria-labelledby="aiTitle">
      <div class="ai-card__copy">
        <h2 class="card-title" id="aiTitle">Meet your AI study partner</h2>
        <p class="muted">Each notebook keeps its own sources, conversation threads, and generated study outputs grounded in your PDFs.</p>
        <a class="btn btn--primary" href="#/assistant">${icon('sparkles', 18)}Start asking</a>
      </div>
      <div class="chat-preview" aria-label="Sample chat preview">
        <div class="msg msg--user"><div class="msg__bubble">Summarize the key concepts in my active notebook.</div></div>
        <div class="msg msg--ai">
          <span class="msg__avatar">${icon('sparkles', 16)}</span>
          <div class="msg__body">
            <div class="msg__bubble">Here are the core takeaways grounded in your uploaded documents, complete with page citations and study actions.</div>
            <span class="badge badge--live">${getAiProvider() === 'weiss' ? 'MINDORA AI' : 'Gemini AI'}</span>
          </div>
        </div>
      </div>
    </section>`;
}

function recentDocsSection() {
  const docs = [...getDocuments()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 4);
  return `
    <section class="panel glass" aria-labelledby="recentTitle">
      <div class="panel__head">
        <h2 class="card-title" id="recentTitle">Recent documents</h2>
        <a class="link-btn" href="#/library">View all</a>
      </div>
      ${
        docs.length
          ? `<ul class="doc-rows">${docs
              .map(
                (doc) => `
            <li class="doc-row">
              <span class="file-badge" aria-hidden="true">${icon('file', 20)}<span>PDF</span></span>
              <div class="doc-row__main">
                <p class="doc-row__title">${escapeHtml(doc.title)}</p>
                <p class="doc-row__meta">${subjectChip(doc.subject)}<span>${doc.pages ? plural(doc.pages, 'page') : 'Pages not read'}</span><span>Updated ${timeAgo(doc.updatedAt)}</span></p>
              </div>
              <button type="button" class="btn btn--soft btn--sm" data-open-doc="${escapeHtml(doc.id)}" aria-label="Open ${escapeHtml(doc.title)}">Open</button>
            </li>`,
              )
              .join('')}</ul>`
          : `<p class="muted">No documents yet. <a class="link-btn" href="#/library" data-focus-upload>Upload your first PDF</a>.</p>`
      }
    </section>`;
}

function plannerSection() {
  const tasks = getTasks();
  const done = tasks.filter((t) => t.done).length;
  const percent = tasks.length ? (done / tasks.length) * 100 : 0;
  const upcoming = tasks.filter((t) => !t.done).sort((a, b) => a.due.localeCompare(b.due)).slice(0, 4);
  return `
    <section class="panel glass" aria-labelledby="deadlinesTitle">
      <div class="panel__head">
        <h2 class="card-title" id="deadlinesTitle">Upcoming deadlines</h2>
        <a class="link-btn" href="#/planner">Open planner</a>
      </div>
      <div class="mini-progress">
        <div class="mini-progress__text"><span>${done} of ${tasks.length} tasks done</span><strong>${Math.round(percent)}%</strong></div>
        ${progressBar(percent, { label: 'Tasks completed' })}
      </div>
      ${
        upcoming.length
          ? `<ul class="task-mini">${upcoming
              .map(
                (task) => `
            <li class="task-mini__item" data-task="${task.id}">
              <label class="check">
                <input type="checkbox" data-toggle-task="${task.id}" aria-label="Mark ${escapeHtml(task.title)} as complete" />
                <span class="check__box">${icon('check', 14)}</span>
              </label>
              <div class="task-mini__main">
                <p class="task-mini__title">${escapeHtml(task.title)}</p>
                <p class="task-mini__meta">${subjectChip(task.subject)}<span class="due ${diffInDays(task.due) < 0 ? 'due--overdue' : ''}">${icon('clock', 14)}${formatDue(task.due)}</span></p>
              </div>
            </li>`,
              )
              .join('')}</ul>`
          : `<p class="muted">Nothing pending. Enjoy the free time, or add a task from the planner.</p>`
      }
    </section>`;
}

function activitySection() {
  const items = getActivity().slice(0, 6);
  return `
    <section class="panel glass" aria-labelledby="activityTitle">
      <div class="panel__head"><h2 class="card-title" id="activityTitle">Recent activity</h2></div>
      <ul class="activity">
        ${items
          .map(
            (a) => `
          <li class="activity__item">
            <span class="activity__icon activity__icon--${a.type}">${icon(ACTIVITY_ICONS[a.type] ?? 'activity', 16)}</span>
            <p class="activity__text">${escapeHtml(a.text)}</p>
            <time class="activity__time">${timeAgo(a.ts)}</time>
          </li>`,
          )
          .join('')}
      </ul>
    </section>`;
}

export default {
  id: 'overview',
  title: 'Overview',
  skeleton: 'dashboard',

  mount(container) {
    let focusTaskId = null;
    const unbindCards = wireNotebookCards(container);

    const render = () => {
      container.innerHTML = `
        ${heroSection()}
        ${statsSection()}
        ${recentNotebooksSection()}
        <div class="grid grid--split">
          <div class="stack">${aiSection()}${recentDocsSection()}</div>
          <div class="stack">${plannerSection()}${activitySection()}</div>
        </div>`;
      hydrateProgress(container);
      if (focusTaskId) {
        $(`[data-task="${focusTaskId}"] input`, container)?.focus();
        focusTaskId = null;
      }
    };

    container.addEventListener('click', (event) => {
      if (event.target.closest('[data-new-notebook]')) {
        openNotebookModal();
        return;
      }
      const openBtn = event.target.closest('[data-open-doc]');
      if (openBtn) {
        const doc = getDocuments().find((d) => d.id === openBtn.dataset.openDoc);
        if (doc) openDocument(doc);
      }
      if (event.target.closest('[data-focus-upload]')) ui.focusUpload = true;
    });

    container.addEventListener('change', (event) => {
      const box = event.target.closest('[data-toggle-task]');
      if (!box) return;
      const next = box.closest('.task-mini__item').nextElementSibling ?? box.closest('.task-mini__item').previousElementSibling;
      focusTaskId = next?.dataset.task ?? null;
      toggleTask(box.dataset.toggleTask);
    });

    render();
    const offData = on('data:changed', render);
    const offAi = on('ai-provider:changed', render);
    return () => {
      unbindCards();
      offData();
      offAi();
    };
  },
};
