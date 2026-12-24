import { openModal } from './modal.js';
import { toast } from './toast.js';
import { escapeHtml, $ } from '../utils/dom.js';
import { renderMathHtml } from '../utils/math.js';
import { icon } from '../utils/icons.js';
import { formatBytes, subjectChip, normalizeTags, timeAgo } from '../utils/format.js';
import { getDocuments, updateDocument } from '../data/store.js';
import { getText } from '../services/text-index.js';
import { api } from '../services/api.js';
import { getStorageDownloadUrl } from '../services/firebase.js';

// PDFs the user picked in THIS browser tab. Browsers cannot keep local files
// after a reload, so these links only live until the page is refreshed.
const localFiles = new Map();

export function registerLocalFile(id, file) {
  localFiles.set(id, { url: URL.createObjectURL(file), file });
}

export function getLocalFile(id) {
  return localFiles.get(id)?.file ?? null;
}

export function forgetLocalFile(id) {
  const entry = localFiles.get(id);
  if (entry) URL.revokeObjectURL(entry.url);
  localFiles.delete(id);
}

export function forgetAllLocalFiles() {
  [...localFiles.keys()].forEach(forgetLocalFile);
}

export function openDocTagsModal(docOrId) {
  const id = typeof docOrId === 'string' ? docOrId : docOrId?.id;
  const doc = getDocuments().find((d) => d.id === id) ?? docOrId;
  if (!doc) return;

  let tags = normalizeTags(doc.tags || [], 12);
  let suggested = new Set(normalizeTags(doc.suggestedTags || [], 12));

  openModal({
    title: 'Document topic tags',
    size: 'md',
    body: `
      <form class="form" id="docTagsForm">
        <p class="muted small">Edit or remove tags for <strong>${escapeHtml(doc.title)}</strong>. Tags help organize and search any topic freely.</p>
        <div class="tag-editor">
          <div class="tag-editor__list" id="docTagList"></div>
          <div class="tag-editor__row">
            <input class="input" id="docTagInput" maxlength="48" placeholder="Add tag and press Enter (e.g. neural-nets, tax-law)" />
            <button type="button" class="btn btn--soft btn--sm" id="docAddTagBtn">Add</button>
          </div>
        </div>
        <div class="tag-ai-row">
          <button type="button" class="btn btn--soft btn--sm" id="docSuggestTagsBtn">${icon('sparkles', 15)}Suggest topics with AI</button>
          <span class="muted small" id="docSuggestHint"></span>
        </div>
      </form>`,
    footer: `
      <button type="button" class="btn btn--ghost" data-close>Cancel</button>
      <button type="submit" form="docTagsForm" class="btn btn--primary">Save tags</button>`,
    onMount: (el, modal) => {
      const listEl = $('#docTagList', el);
      const inputEl = $('#docTagInput', el);
      const suggestBtn = $('#docSuggestTagsBtn', el);
      const hintEl = $('#docSuggestHint', el);

      const render = () => {
        listEl.innerHTML = tags.length
          ? tags
              .map(
                (t) => `
              <span class="tag-pill ${suggested.has(t) ? 'tag-pill--ai' : ''}">
                <span>#${escapeHtml(t)}${suggested.has(t) ? ' <em>AI</em>' : ''}</span>
                <button type="button" class="tag-pill__remove" data-remove-doc-tag="${escapeHtml(t)}" aria-label="Remove tag ${escapeHtml(t)}">${icon('x', 12)}</button>
              </span>`,
              )
              .join('')
          : '<span class="muted small">No tags yet. Type one below or click Suggest topics with AI.</span>';
      };

      const commit = () => {
        const fresh = normalizeTags([...tags, inputEl.value], 12);
        tags = fresh;
        inputEl.value = '';
        render();
      };

      render();
      inputEl.focus();

      $('#docAddTagBtn', el).addEventListener('click', commit);
      inputEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ',') {
          e.preventDefault();
          commit();
        }
      });
      listEl.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-remove-doc-tag]');
        if (!btn) return;
        const target = btn.dataset.removeDocTag;
        tags = tags.filter((t) => t !== target);
        suggested.delete(target);
        render();
      });

      suggestBtn.addEventListener('click', async () => {
        suggestBtn.disabled = true;
        hintEl.textContent = 'Analyzing topics...';
        try {
          const pages = (await getText(doc.id)) ?? [];
          const detected = await api.detectTopics({ docTitle: doc.title, pages });
          if (detected.length) {
            detected.forEach((t) => suggested.add(t));
            tags = normalizeTags([...tags, ...detected], 12);
            render();
            hintEl.textContent = `Added ${detected.length} topic tag${detected.length === 1 ? '' : 's'}.`;
          } else {
            hintEl.textContent = 'No extra tags suggested.';
          }
        } catch (err) {
          hintEl.textContent = err.message || 'Topic detection unavailable.';
        } finally {
          suggestBtn.disabled = false;
        }
      });

      $('#docTagsForm', el).addEventListener('submit', (e) => {
        e.preventDefault();
        if (inputEl.value.trim()) commit();
        updateDocument(doc.id, {
          tags,
          suggestedTags: [...suggested].filter((t) => tags.includes(t)),
        });
        toast('Document tags updated');
        modal.close();
      });
    },
  });
}

function renderExtractedPagesHtml(pages) {
  if (!Array.isArray(pages) || !pages.length) {
    return '<p class="muted small">No extracted text or equations saved for this document yet.</p>';
  }
  return `
    <div class="doc-ocr-pages">
      ${pages
        .map((p) => {
          const blocks = String(p.text || '')
            .split(/\n{2,}/)
            .map((b) => b.trim())
            .filter(Boolean);
          const bodyHtml = blocks.length
            ? blocks.map((b) => `<p>${renderMathHtml(b).replace(/\n/g, '<br />')}</p>`).join('')
            : '<p class="muted small">(No text detected on this page)</p>';
          return `
            <article class="doc-ocr-page">
              <header class="doc-ocr-page__head">
                <span>Page ${escapeHtml(String(p.page))}</span>
              </header>
              <div class="doc-ocr-page__body">${bodyHtml}</div>
            </article>`;
        })
        .join('')}
    </div>`;
}

export async function openDocument(doc) {
  const entry = localFiles.get(doc.id);
  const pages = await getText(doc.id).catch(() => null);
  const hasExtracted = Array.isArray(pages) && pages.some((p) => String(p.text || '').trim().length > 0);
  const safeUrl = (raw) => {
    try {
      const u = new URL(String(raw || '').trim());
      return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : '';
    } catch {
      return '';
    }
  };
  const originalSourceUrl = safeUrl(doc.landingUrl || doc.sourceUrl);
  const attributionHtml = originalSourceUrl
    ? `<p class="notice notice--info">${icon('external', 16)}<span>Source: <strong>${escapeHtml(doc.websiteName || doc.domain || 'External website')}</strong>${doc.author ? ` · ${escapeHtml(doc.author)}` : ''}${doc.publishedDate ? ` · ${escapeHtml(doc.publishedDate)}` : ''} · <a href="${escapeHtml(originalSourceUrl)}" target="_blank" rel="noopener noreferrer" class="link-btn">Visit original website</a></span></p>`
    : '';

  let previewUrl = entry?.url || '';
  if (!previewUrl && doc.storagePath) {
    try {
      previewUrl = safeUrl(await getStorageDownloadUrl(doc.storagePath));
    } catch {
      previewUrl = safeUrl(doc.downloadUrl);
    }
  } else if (!previewUrl && doc.downloadUrl) {
    previewUrl = safeUrl(doc.downloadUrl);
  }

  if (previewUrl) {
    openModal({
      title: doc.title,
      size: 'lg',
      body: `
        ${attributionHtml}
        ${
          hasExtracted
            ? `<div class="doc-view-tabs" role="tablist" aria-label="Document view mode">
                 <button type="button" class="doc-view-tab" role="tab" data-doc-tab="pdf" aria-selected="true">PDF Preview</button>
                 <button type="button" class="doc-view-tab" role="tab" data-doc-tab="ocr" aria-selected="false">Extracted Text &amp; Equations</button>
               </div>`
            : ''
        }
        <div id="docPanePdf">
          <iframe src="${escapeHtml(previewUrl)}" title="${escapeHtml(doc.title)}" style="width:100%;height:68vh;border:0;border-radius:12px;background:#f8fafc;"></iframe>
        </div>
        ${hasExtracted ? `<div id="docPaneOcr" hidden>${renderExtractedPagesHtml(pages)}</div>` : ''}`,
      footer: `
        <button type="button" class="btn btn--ghost" data-edit-tags>${icon('edit', 16)}Edit tags</button>
        ${originalSourceUrl ? `<a class="btn btn--ghost" href="${escapeHtml(originalSourceUrl)}" target="_blank" rel="noopener noreferrer">${icon('external', 16)}Original source</a>` : ''}
        <a class="btn btn--soft" href="${escapeHtml(previewUrl)}" download="${escapeHtml(doc.title)}" target="_blank" rel="noopener noreferrer">${icon('download', 16)}Download PDF</a>
        <button type="button" class="btn btn--primary" data-close>Close</button>`,
      onMount: (el, modal) => {
        el.querySelectorAll('[data-doc-tab]').forEach((tab) => {
          tab.addEventListener('click', () => {
            const target = tab.dataset.docTab;
            el.querySelectorAll('[data-doc-tab]').forEach((b) => b.setAttribute('aria-selected', String(b === tab)));
            const pdfPane = $('#docPanePdf', el);
            const ocrPane = $('#docPaneOcr', el);
            if (pdfPane) pdfPane.hidden = target !== 'pdf';
            if (ocrPane) ocrPane.hidden = target !== 'ocr';
          });
        });
        $('[data-edit-tags]', el).addEventListener('click', () => {
          modal.close();
          openDocTagsModal(doc.id);
        });
      },
    });
    return;
  }

  const note =
    doc.source === 'web'
      ? 'This PDF was imported from an online source. Extracted text stays saved in your browser for RAG chat; open the original source link to re-download the PDF file.'
      : doc.source === 'local' || doc.source === 'storage'
        ? 'Cloud PDF preview is unavailable for this entry right now. Enable Firebase Storage to store raw PDF files across sessions, or re-upload the file to preview pages.'
        : 'This is a starter sample entry. Upload your own PDF to preview pages and extract text for MINDORA AI.';

  openModal({
    title: doc.title,
    size: hasExtracted ? 'lg' : 'md',
    body: `
      <div class="doc-preview">
        <div class="doc-preview__icon">${icon('file', 28)}</div>
        <div>
          ${subjectChip(doc.subject)}
          <dl class="meta-list">
            <div><dt>Pages</dt><dd>${doc.pages ?? 'Not read yet'}</dd></div>
            <div><dt>Size</dt><dd>${formatBytes(doc.size)}</dd></div>
            <div><dt>Updated</dt><dd>${timeAgo(doc.updatedAt)}</dd></div>
            <div><dt>Tags</dt><dd>${doc.tags?.length ? doc.tags.map((t) => `#${escapeHtml(t)}`).join(' ') : 'None'}</dd></div>
          </dl>
        </div>
      </div>
      ${attributionHtml}
      <p class="notice notice--info">${icon('info', 18)}<span>${note}</span></p>
      ${hasExtracted ? `<h3 style="margin:14px 0 8px;font-size:15px;">Extracted Text &amp; Equations</h3>${renderExtractedPagesHtml(pages)}` : ''}`,
    footer: `
      <button type="button" class="btn btn--soft" data-edit-tags>${icon('edit', 16)}Edit tags</button>
      ${originalSourceUrl ? `<a class="btn btn--soft" href="${escapeHtml(originalSourceUrl)}" target="_blank" rel="noopener noreferrer">${icon('external', 16)}Open source</a>` : ''}
      <button type="button" class="btn btn--primary" data-close>Close</button>`,
    onMount: (el, modal) => {
      $('[data-edit-tags]', el).addEventListener('click', () => {
        modal.close();
        openDocTagsModal(doc.id);
      });
    },
  });
}
