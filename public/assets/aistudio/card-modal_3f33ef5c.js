import { openModal } from './modal.js';
import { toast } from './toast.js';
import { addCard } from '../data/store.js';
import { SUBJECTS } from '../config.js';
import { escapeHtml } from '../utils/dom.js';

/** Dialog for creating a new flashcard. */
export function openCardModal({ subject = 'dbms' } = {}) {
  openModal({
    title: 'Create flashcard',
    body: `
      <form class="form" id="cardForm" novalidate>
        <div class="field">
          <label for="cardSubject">Subject</label>
          <select class="select" id="cardSubject" name="subject">
            ${SUBJECTS.map((s) => `<option value="${s.id}" ${s.id === subject ? 'selected' : ''}>${escapeHtml(s.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label for="cardFront">Question (front)</label>
          <textarea class="textarea" id="cardFront" name="front" rows="2" maxlength="160" required placeholder="What is a primary key?"></textarea>
          <p class="field__error" id="cardFrontError" hidden></p>
        </div>
        <div class="field">
          <label for="cardBack">Answer (back)</label>
          <textarea class="textarea" id="cardBack" name="back" rows="3" maxlength="300" required placeholder="A column that uniquely identifies each row."></textarea>
          <p class="field__error" id="cardBackError" hidden></p>
        </div>
      </form>`,
    footer: `
      <button type="button" class="btn btn--ghost" data-close>Cancel</button>
      <button type="submit" form="cardForm" class="btn btn--primary">Add flashcard</button>`,
    onMount: (el, modal) => {
      const form = el.querySelector('#cardForm');
      const showError = (id, message) => {
        const node = el.querySelector(id);
        node.textContent = message;
        node.hidden = !message;
      };
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const data = Object.fromEntries(new FormData(form));
        const front = data.front.trim();
        const back = data.back.trim();
        showError('#cardFrontError', front ? '' : 'Write the question for the front of the card.');
        showError('#cardBackError', back ? '' : 'Write the answer for the back of the card.');
        if (!front || !back) return;
        addCard({ subject: data.subject, front, back });
        toast('Flashcard added');
        modal.close(true);
      });
    },
  });
}
