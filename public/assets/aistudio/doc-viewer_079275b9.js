import { openModal } from './modal.js';
import { escapeHtml } from '../utils/dom.js';
import { icon } from '../utils/icons.js';
import { formatBytes, subjectChip, timeAgo } from '../utils/format.js';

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

export function openDocument(doc) {
  const entry = localFiles.get(doc.id);
  if (entry) {
    window.open(entry.url, '_blank', 'noopener');
    return;
  }

  const note =
    doc.source === 'local'
      ? 'This file was added in an earlier visit. Browsers do not keep local files after a reload, so add it again to preview it.'
      : 'This is demo data, so there is no PDF behind it. Once the FastAPI backend is connected, this button opens the stored PDF.';

  openModal({
    title: doc.title,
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
      <p class="notice notice--info">${icon('info', 18)}<span>${note}</span></p>`,
    footer: '<button type="button" class="btn btn--primary" data-close>Close</button>',
  });
}
