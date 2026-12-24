import { openModal } from './modal.js';
import { toast } from './toast.js';
import { icon, weissNotebookSymbol } from '../utils/icons.js';
import { escapeHtml, $, $$ } from '../utils/dom.js';
import { subjectChip, normalizeTags, plural } from '../utils/format.js';
import {
  getDocuments,
  getNotebook,
  createNotebook,
  updateNotebook,
  setActiveNotebookId,
} from '../data/store.js';

function renderTagChipsHTML(tags) {
  return tags
    .map(
      (tag) => `
    <span class="tag-pill">
      <span>#${escapeHtml(tag)}</span>
      <button type="button" class="tag-pill__remove" data-remove-tag="${escapeHtml(tag)}" aria-label="Remove tag ${escapeHtml(tag)}">${icon('x', 12)}</button>
    </span>`,
    )
    .join('');
}

export function openNotebookModal({ notebook = null, onDone = null } = {}) {
  const isEdit = Boolean(notebook);
  const docs = getDocuments();
  const initialDocs = new Set(notebook?.docIds ?? []);
  let tags = normalizeTags(notebook?.tags || []);

  openModal({
    title: isEdit ? 'Edit notebook' : 'New notebook',
    size: 'md',
    body: `
      <form class="form" id="nbForm" novalidate>
        <div class="nb-modal-hero">
          <span class="nb-modal-hero__icon">${weissNotebookSymbol(38)}</span>
          <div>
            <p class="nb-modal-hero__title">${isEdit ? 'Update notebook details' : 'Create a notebook for any topic'}</p>
            <p class="muted small">Each notebook keeps its own sources, AI chat history, and Studio outputs.</p>
          </div>
        </div>
        <div class="field">
          <label for="nbTitle">Notebook title</label>
          <input class="input" id="nbTitle" maxlength="80" required placeholder="e.g. Operating Systems, Personal Finance, ML Research" value="${escapeHtml(notebook?.title ?? '')}" />
          <p class="field__error" id="nbTitleErr" hidden>Please enter a notebook title.</p>
        </div>
        <div class="field">
          <label for="nbDesc">Short focus note <span class="muted">(optional)</span></label>
          <input class="input" id="nbDesc" maxlength="120" placeholder="Topics, chapters, or research scope" value="${escapeHtml(notebook?.description ?? '')}" />
        </div>
        <div class="field">
          <label for="nbTagInput">Custom tags <span class="muted">(optional)</span></label>
          <div class="tag-editor" id="nbTagEditor">
            <div class="tag-editor__list" id="nbTagList"></div>
            <div class="tag-editor__row">
              <input class="input" id="nbTagInput" maxlength="48" placeholder="Type a topic tag and press Enter (e.g. systems, ml, history)" />
              <button type="button" class="btn btn--soft btn--sm" id="nbAddTagBtn">Add</button>
            </div>
          </div>
        </div>
        ${
          !isEdit && docs.length
            ? `<div class="field">
                <label>Select existing PDFs from Knowledge Library <span class="muted">(optional)</span></label>
                <div class="nb-pick-list">
                  ${docs
                    .map((d) => {
                      const tagText = (d.tags || []).slice(0, 2).map((t) => `#${escapeHtml(t)}`).join(' ');
                      return `
                    <label class="nb-pick-item">
                      <input type="checkbox" name="nbDoc" value="${escapeHtml(d.id)}" ${initialDocs.has(d.id) ? 'checked' : ''} />
                      <span class="nb-pick-item__title">${escapeHtml(d.title)}</span>
                      ${d.subject ? subjectChip(d.subject) : tagText ? `<span class="muted small">${tagText}</span>` : ''}
                    </label>`;
                    })
                    .join('')}
                </div>
              </div>`
            : ''
        }
      </form>`,
    footer: `
      <button type="button" class="btn btn--ghost" data-close>Cancel</button>
      <button type="submit" form="nbForm" class="btn btn--primary">${isEdit ? 'Save changes' : `${icon('plus', 16)}Create notebook`}</button>`,
    onMount: (el, modal) => {
      const titleInput = $('#nbTitle', el);
      const errEl = $('#nbTitleErr', el);
      const tagInput = $('#nbTagInput', el);
      const tagListEl = $('#nbTagList', el);

      const renderTags = () => {
        tagListEl.innerHTML = renderTagChipsHTML(tags);
        tagListEl.hidden = tags.length === 0;
      };

      const commitTagInput = () => {
        const fresh = normalizeTags([...tags, tagInput.value], 8);
        if (fresh.length !== tags.length) {
          tags = fresh;
          renderTags();
        }
        tagInput.value = '';
      };

      renderTags();
      titleInput.focus();
      if (isEdit) titleInput.select();

      $('#nbAddTagBtn', el).addEventListener('click', commitTagInput);
      tagInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ',') {
          e.preventDefault();
          commitTagInput();
        }
      });
      tagListEl.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-remove-tag]');
        if (!btn) return;
        const target = btn.dataset.removeTag;
        tags = tags.filter((t) => t !== target);
        renderTags();
      });

      $('#nbForm', el).addEventListener('submit', (event) => {
        event.preventDefault();
        const title = titleInput.value.trim();
        if (!title) {
          errEl.hidden = false;
          titleInput.focus();
          return;
        }
        errEl.hidden = true;
        if (tagInput.value.trim()) commitTagInput();
        const description = $('#nbDesc', el).value.trim();

        if (isEdit) {
          updateNotebook(notebook.id, { title, description, tags });
          toast('Notebook updated');
          modal.close();
          if (onDone) onDone(getNotebook(notebook.id));
          return;
        }

        const checkedIds = $$('input[name="nbDoc"]:checked', el).map((c) => c.value);
        const created = createNotebook({ title, subject: null, description, tags, docIds: checkedIds });
        toast(`Notebook "${created.title}" created`);
        modal.close();
        if (onDone) onDone(created);
        else location.hash = '#/assistant';
      });
    },
  });
}

export function openLinkSourcesModal(notebookId) {
  const nb = getNotebook(notebookId);
  if (!nb) return;
  const docs = getDocuments();
  const linked = new Set(nb.docIds || []);

  openModal({
    title: `Sources in "${nb.title}"`,
    size: 'md',
    body: docs.length
      ? `
        <p class="muted small">Choose which PDFs from your Knowledge Library appear inside this notebook (${plural(docs.length, 'available document')}).</p>
        <form class="form" id="linkSrcForm">
          <div class="nb-pick-list nb-pick-list--tall">
            ${docs
              .map((d) => {
                const tagText = (d.tags || []).slice(0, 2).map((t) => `#${escapeHtml(t)}`).join(' ');
                return `
              <label class="nb-pick-item">
                <input type="checkbox" name="srcDoc" value="${escapeHtml(d.id)}" ${linked.has(d.id) ? 'checked' : ''} />
                <span class="nb-pick-item__title">${escapeHtml(d.title)}</span>
                ${d.subject ? subjectChip(d.subject) : tagText ? `<span class="muted small">${tagText}</span>` : ''}
              </label>`;
              })
              .join('')}
          </div>
        </form>`
      : `<p class="muted">No documents in your library yet. Upload a PDF first.</p>`,
    footer: docs.length
      ? `<button type="button" class="btn btn--ghost" data-close>Cancel</button>
         <button type="submit" form="linkSrcForm" class="btn btn--primary">Update notebook sources</button>`
      : `<button type="button" class="btn btn--primary" data-close>Close</button>`,
    onMount: (el, modal) => {
      const form = $('#linkSrcForm', el);
      if (!form) return;
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const selectedIds = $$('input[name="srcDoc"]:checked', el).map((c) => c.value);
        const deselected = (nb.deselectedDocIds || []).filter((id) => selectedIds.includes(id));
        updateNotebook(nb.id, { docIds: selectedIds, deselectedDocIds: deselected });
        toast(`Updated sources (${plural(selectedIds.length, 'source')})`);
        modal.close();
      });
    },
  });
}

export function openNotebookWorkspace(notebookId) {
  setActiveNotebookId(notebookId, { touch: true });
  if (location.hash !== '#/assistant') {
    location.hash = '#/assistant';
  }
}
