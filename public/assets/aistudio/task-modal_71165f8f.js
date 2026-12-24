import { openModal } from './modal.js';
import { toast } from './toast.js';
import { addTask, updateTask } from '../data/store.js';
import { SUBJECTS, PRIORITIES } from '../config.js';
import { escapeHtml } from '../utils/dom.js';
import { todayISO } from '../utils/format.js';

const options = (list, selected) =>
  list.map((o) => `<option value="${o.id}" ${o.id === selected ? 'selected' : ''}>${escapeHtml(o.name)}</option>`).join('');

/** Create a task, or edit one when `task` is passed. */
export function openTaskModal({ task = null, due = '' } = {}) {
  const editing = Boolean(task);
  openModal({
    title: editing ? 'Edit task' : 'New task',
    body: `
      <form class="form" id="taskForm" novalidate>
        <div class="field">
          <label for="taskTitle">Task title</label>
          <input class="input" id="taskTitle" name="title" maxlength="80" required placeholder="e.g. Finish DBMS worksheet" value="${escapeHtml(task?.title ?? '')}" />
          <p class="field__error" id="taskTitleError" hidden></p>
        </div>
        <div class="field-row">
          <div class="field">
            <label for="taskSubject">Subject</label>
            <select class="select" id="taskSubject" name="subject">${options(SUBJECTS, task?.subject ?? 'dbms')}</select>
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

        const fields = { title, subject: data.subject, priority: data.priority, due: data.due };
        if (editing) updateTask(task.id, fields);
        else addTask(fields);
        toast(editing ? 'Task updated' : 'Task added');
        modal.close(true);
      });
    },
  });
}
