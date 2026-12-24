import { openModal } from './modal.js';
import { toast } from './toast.js';
import { addCard, getAllCards, getNotebooks, getActiveNotebook } from '../data/store.js';
import { escapeHtml } from '../utils/dom.js';
import { subjectName } from '../utils/format.js';

/** Dialog for creating a new flashcard on any topic. */
export function openCardModal({ subject = '' } = {}) {
  const activeNb = getActiveNotebook();
  const initialTopic = subject && subject !== 'all' ? subjectName(subject) : activeNb?.title ?? '';
  const suggestions = [
    ...new Set([
      ...getAllCards().map((c) => subjectName(c.subject)).filter(Boolean),
      ...getNotebooks().map((n) => n.title).filter(Boolean),
    ]),
  ].slice(0, 20);

  openModal({
    title: 'Create flashcard',
    body: `
      <form class="form" id="cardForm" novalidate>
        <div class="field">
          <label for="cardTopic">Topic <span class="muted">(optional)</span></label>
          <input class="input" id="cardTopic" name="subject" maxlength="60" list="cardTopicList" placeholder="e.g. Organic Chemistry, Finance, Linear Algebra" value="${escapeHtml(initialTopic)}" />
          <datalist id="cardTopicList">
            ${suggestions.map((t) => `<option value="${escapeHtml(t)}"></option>`).join('')}
          </datalist>
        </div>
        <div class="field">
          <label for="cardFront">Question (front)</label>
          <textarea class="textarea" id="cardFront" name="front" rows="2" maxlength="160" required placeholder="What is the core principle or concept?"></textarea>
          <p class="field__error" id="cardFrontError" hidden></p>
        </div>
        <div class="field">
          <label for="cardBack">Answer (back)</label>
          <textarea class="textarea" id="cardBack" name="back" rows="3" maxlength="300" required placeholder="Write a concise, clear explanation."></textarea>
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
        const topic = String(data.subject || '').trim();
        showError('#cardFrontError', front ? '' : 'Write the question for the front of the card.');
        showError('#cardBackError', back ? '' : 'Write the answer for the back of the card.');
        if (!front || !back) return;
        addCard({ subject: topic || null, front, back });
        toast('Flashcard added');
        modal.close(true);
      });
    },
  });
}
