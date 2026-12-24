import { openModal } from './modal.js';
import { toast } from './toast.js';
import { addTask, updateTask, getTasks, getNotebooks } from '../data/store.js';
import { PRIORITIES } from '../config.js';
import { escapeHtml } from '../utils/dom.js';
import { todayISO, subjectName } from '../utils/format.js';

const options = (list, selected) =>
  list.map((o) => `<option value="${o.id}" ${o.id === selected ? 'selected' : ''}>${escapeHtml(o.name)}</option>`).join('');

/** Create a task, or edit one when `task` is passed. */
export function openTaskModal({ task = null, due = '' } = {}) {
  const editing = Boolean(task);
  const suggestions = [
    ...new Set([
      ...getTasks().map((t) => subjectName(t.subject)).filter(Boolean),
      ...getNotebooks().map((n) => n.title).filter(Boolean),
    ]),
  ].slice(0, 20);

  openModal({
    title: editing ? 'Edit task' : 'New task',
    body: `
      <form class="form" id="taskForm" novalidate>
        <div class="field">
          <label for="taskTitle">Task title</label>
          <input class="input" id="taskTitle" name="title" maxlength="80" required placeholder="e.g. Review Chapter 3 summary" value="${escapeHtml(task?.title ?? '')}" />
          <p class="field__error" id="taskTitleError" hidden></p>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="taskSubject">Topic <span class="muted">(optional)</span></label>
            <input class="input" id="taskSubject" name="subject" maxlength="60" list="taskTopicList" placeholder="e.g. Physics, Finance, Thesis" value="${escapeHtml(subjectName(task?.subject ?? ''))}" />
            <datalist id="taskTopicList">
              ${suggestions.map((t) => `<option value="${escapeHtml(t)}"></option>`).join('')}
            </datalist>
          </div>
          <div class="field">
            <label for="taskPriority">Priority</label>
            <select class="select" id="taskPriority" name="priority">${options(PRIORITIES, task?.priority ?? 'medium')}</select>
          </div>
        </div>
        <div class="field">
          <label for="taskDue">Due date</label>
          <input class="input" type="date" id="taskDue" name="due" required value="${task?.due ?? (due || todayISO())}" />
          <p class="field__error" id="taskDueError" hidden></p>
        </div>
      </form>`,
    footer: `
      <button type="button" class="btn btn--ghost" data-close>Cancel</button>
      <button type="submit" form="taskForm" class="btn btn--primary">${editing ? 'Save changes' : 'Add task'}</button>`,
    onMount: (el, modal) => {
      const form = el.querySelector('#taskForm');
      const showError = (id, message) => {
        const node = el.querySelector(id);
        node.textContent = message;
        node.hidden = !message;
      };
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const data = Object.fromEntries(new FormData(form));
        const title = data.title.trim();
        showError('#taskTitleError', title ? '' : 'Enter a title so you can recognise this task later.');
        showError('#taskDueError', data.due ? '' : 'Pick a due date.');
        if (!title || !data.due) return;

        const topic = String(data.subject || '').trim();
        const fields = { title, subject: topic || null, priority: data.priority, due: data.due };
        if (editing) updateTask(task.id, fields);
        else addTask(fields);
        toast(editing ? 'Task updated' : 'Task added');
        modal.close(true);
      });
    },
  });
}
