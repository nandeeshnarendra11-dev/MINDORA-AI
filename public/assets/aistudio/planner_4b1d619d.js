import { icon } from '../utils/icons.js';
import { escapeHtml, hydrateProgress, progressBar, $ } from '../utils/dom.js';
import { SUBJECTS, PRIORITIES } from '../config.js';
import { subjectChip, formatDue, diffInDays, toISODate, parseISODate, todayISO, plural } from '../utils/format.js';
import { getTasks, toggleTask, deleteTask } from '../data/store.js';
import { openTaskModal } from '../components/task-modal.js';
import { confirmModal } from '../components/modal.js';
import { toast } from '../components/toast.js';
import { on } from '../utils/events.js';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const STATUS_FILTERS = [
  { id: 'all', name: 'All' },
  { id: 'pending', name: 'Pending' },
  { id: 'done', name: 'Completed' },
];

// Filters stay when you leave and come back.
const view = { status: 'all', subject: 'all', date: null, month: new Date() };

function taskItem(task) {
  const overdue = !task.done && diffInDays(task.due) < 0;
  const prio = PRIORITIES.find((p) => p.id === task.priority)?.name ?? 'Medium';
  const title = escapeHtml(task.title);
  return `
    <li class="task priority-${task.priority} ${task.done ? 'is-done' : ''}" data-task="${task.id}">
      <label class="check">
        <input type="checkbox" data-toggle ${task.done ? 'checked' : ''} aria-label="Mark ${title} as ${task.done ? 'not done' : 'complete'}" />
        <span class="check__box">${icon('check', 14)}</span>
      </label>
      <div class="task__main">
        <p class="task__title">${title}</p>
        <p class="task__meta">
          ${subjectChip(task.subject)}
          <span class="due ${overdue ? 'due--overdue' : ''}">${icon('clock', 14)}${formatDue(task.due, { done: task.done })}</span>
          <span class="prio prio--${task.priority}">${prio} priority</span>
        </p>
      </div>
      <div class="task__actions">
        <button type="button" class="btn btn--icon btn--ghost" data-edit aria-label="Edit ${title}">${icon('edit', 18)}</button>
        <button type="button" class="btn btn--icon btn--ghost btn--danger-ghost" data-delete aria-label="Delete ${title}">${icon('trash', 18)}</button>
      </div>
    </li>`;
}

export default {
  id: 'planner',
  title: 'Study Planner',
  skeleton: 'generic',

  mount(container) {
    let focusId = null;

    container.innerHTML = `
      <header class="page-head">
        <div>
          <h1 class="page-title">Plan your study time</h1>
          <p class="page-sub">Add deadlines, tick them off and see what's coming up.</p>
        </div>
        <button type="button" class="btn btn--primary" id="newTask">${icon('plus', 18)}New task</button>
      </header>

      <section class="grid grid--stats" id="plStats" aria-label="Progress"></section>

      <div class="planner-layout">
        <section class="panel glass" aria-labelledby="tasksTitle">
          <div class="panel__head">
            <h2 class="card-title" id="tasksTitle">Tasks</h2>
            <div class="field field--inline">
              <label for="plSubject">Subject</label>
              <select class="select" id="plSubject">
                <option value="all">All subjects</option>
                ${SUBJECTS.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="segmented segmented--text" role="group" aria-label="Show tasks" id="plStatus">
            ${STATUS_FILTERS.map((f) => `<button type="button" data-status="${f.id}" aria-pressed="${view.status === f.id}">${f.name}</button>`).join('')}
          </div>
          <div id="plDate"></div>
          <ul class="task-list" id="plList"></ul>
        </section>

        <section class="panel glass calendar" id="plCal" aria-label="Calendar"></section>
      </div>`;

    $('#plSubject', container).value = view.subject;

    /* ------------------------------- Stats ------------------------------- */
    function renderStats() {
      const tasks = getTasks();
      const done = tasks.filter((t) => t.done).length;
      const overdue = tasks.filter((t) => !t.done && diffInDays(t.due) < 0).length;
      const percent = tasks.length ? (done / tasks.length) * 100 : 0;
      const tile = (label, value, tone = '') => `<article class="stat-card stat-card--small glass"><p class="stat-card__value ${tone}">${value}</p><p class="stat-card__label">${label}</p></article>`;
      $('#plStats', container).innerHTML = `
        ${tile('Total tasks', tasks.length)}
        ${tile('Completed', done, 'tone-success')}
        ${tile('Pending', tasks.length - done)}
        ${tile('Overdue', overdue, overdue ? 'tone-danger' : '')}
        <article class="stat-card stat-card--wide glass">
          <div class="mini-progress__text"><span>Overall progress</span><strong>${Math.round(percent)}%</strong></div>
          ${progressBar(percent, { label: 'Overall task progress' })}
        </article>`;
      hydrateProgress($('#plStats', container));
    }

    /* -------------------------------- List ------------------------------- */
    function visibleTasks() {
      return getTasks()
        .filter((t) => (view.status === 'all' ? true : view.status === 'done' ? t.done : !t.done))
        .filter((t) => view.subject === 'all' || t.subject === view.subject)
        .filter((t) => !view.date || t.due === view.date)
        .sort((a, b) => Number(a.done) - Number(b.done) || (a.done ? b.due.localeCompare(a.due) : a.due.localeCompare(b.due)));
    }

    function renderList() {
      const list = visibleTasks();
      const total = getTasks().length;

      $('#plDate', container).innerHTML = view.date
        ? `<p class="date-filter">${icon('calendar', 16)}<span>Showing ${parseISODate(view.date).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</span>
             <button type="button" class="link-btn" data-action="add-on-date">Add task</button>
             <button type="button" class="link-btn" data-action="clear-date">Show all dates</button></p>`
        : '';

      if (!list.length) {
        $('#plList', container).innerHTML = `
          <li class="empty empty--flat">
            <span class="empty__icon">${icon('calendar', 28)}</span>
            <h3 class="empty__title">${total ? 'No tasks match these filters' : 'No tasks yet'}</h3>
            <p class="muted">${total ? 'Change the filters, or add something new.' : 'Add your first deadline to see it here.'}</p>
            <button type="button" class="btn btn--primary btn--sm" data-action="add">${icon('plus', 16)}New task</button>
          </li>`;
      } else {
        $('#plList', container).innerHTML = list.map(taskItem).join('');
      }

      if (focusId) {
        $(`[data-task="${focusId}"] input`, container)?.focus();
        focusId = null;
      }
    }

    /* ------------------------------ Calendar ----------------------------- */
    function renderCalendar() {
      const year = view.month.getFullYear();
      const month = view.month.getMonth();
      const offset = (new Date(year, month, 1).getDay() + 6) % 7; // week starts on Monday
      const start = new Date(year, month, 1 - offset);
      const byDate = {};
      getTasks().forEach((t) => (byDate[t.due] = [...(byDate[t.due] ?? []), t]));
      const today = todayISO();

      const cells = Array.from({ length: 42 }, (_, i) => {
        const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
        const iso = toISODate(date);
        const tasks = byDate[iso] ?? [];
        const label = `${date.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}${tasks.length ? `, ${plural(tasks.length, 'task')}` : ''}`;
        const classes = ['cal__day', date.getMonth() !== month && 'is-out', iso === today && 'is-today', iso === view.date && 'is-selected'].filter(Boolean).join(' ');
        const dots = tasks.slice(0, 3).map((t) => `<i class="dot dot--${t.done ? 'done' : t.priority}"></i>`).join('');
        return `<button type="button" class="${classes}" data-date="${iso}" aria-label="${label}" aria-pressed="${iso === view.date}"><span class="cal__num">${date.getDate()}</span><span class="cal__dots">${dots}</span></button>`;
      });

      $('#plCal', container).innerHTML = `
        <div class="panel__head">
          <h2 class="card-title">${view.month.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}</h2>
          <div class="cal__nav">
            <button type="button" class="btn btn--icon btn--ghost" data-cal="-1" aria-label="Previous month">${icon('chevronLeft', 18)}</button>
            <button type="button" class="btn btn--soft btn--sm" data-cal="today">Today</button>
            <button type="button" class="btn btn--icon btn--ghost" data-cal="1" aria-label="Next month">${icon('chevronRight', 18)}</button>
          </div>
        </div>
        <div class="cal__weekdays" aria-hidden="true">${WEEKDAYS.map((d) => `<span>${d}</span>`).join('')}</div>
        <div class="cal__grid">${cells.join('')}</div>
        <p class="cal__legend muted small"><i class="dot dot--high"></i>High <i class="dot dot--medium"></i>Medium <i class="dot dot--low"></i>Low <i class="dot dot--done"></i>Done</p>`;
    }

    const renderAll = () => {
      renderStats();
      renderList();
      renderCalendar();
    };

    /* ------------------------------- Events ------------------------------ */
    $('#newTask', container).addEventListener('click', () => openTaskModal({ due: view.date ?? '' }));

    $('#plSubject', container).addEventListener('change', (event) => {
      view.subject = event.target.value;
      renderList();
    });

    $('#plStatus', container).addEventListener('click', (event) => {
      const btn = event.target.closest('[data-status]');
      if (!btn) return;
      view.status = btn.dataset.status;
      container.querySelectorAll('[data-status]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      renderList();
    });

    container.addEventListener('change', (event) => {
      const box = event.target.closest('[data-toggle]');
      if (!box) return;
      focusId = box.closest('.task').dataset.task;
      toggleTask(focusId);
    });

    container.addEventListener('click', async (event) => {
      const action = event.target.closest('[data-action]')?.dataset.action;
      if (action === 'add') openTaskModal({ due: view.date ?? '' });
      if (action === 'add-on-date') openTaskModal({ due: view.date });
      if (action === 'clear-date') {
        view.date = null;
        renderList();
        renderCalendar();
      }

      const cal = event.target.closest('[data-cal]')?.dataset.cal;
      if (cal) {
        view.month = cal === 'today' ? new Date() : new Date(view.month.getFullYear(), view.month.getMonth() + Number(cal), 1);
        renderCalendar();
      }

      const day = event.target.closest('[data-date]');
      if (day) {
        view.date = view.date === day.dataset.date ? null : day.dataset.date;
        renderList();
        renderCalendar();
        $(`[data-date="${day.dataset.date}"]`, container)?.focus();
      }

      const row = event.target.closest('.task');
      if (!row) return;
      const task = getTasks().find((t) => t.id === row.dataset.task);
      if (!task) return;
      if (event.target.closest('[data-edit]')) openTaskModal({ task });
      if (event.target.closest('[data-delete]')) {
        const ok = await confirmModal({ title: 'Delete task?', message: `"${task.title}" will be removed from your planner.`, confirmLabel: 'Delete', danger: true });
        if (ok) {
          deleteTask(task.id);
          toast('Task deleted');
        }
      }
    });

    renderAll();
    return on('data:changed', renderAll);
  },
};
