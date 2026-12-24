// AI Study Assistant: a three-panel notebook.  Sources | Chat | Studio
import { icon } from '../utils/icons.js';
import { escapeHtml, uid, $, $$ } from '../utils/dom.js';
import { subjectChip, timeAgo, plural } from '../utils/format.js';
import { SUBJECTS } from '../config.js';
import { USE_DEMO } from '../services/api.js';
import { getDocuments, getSelectedDocs, getDeselected, setDeselected, getStudioItems, addStudioItem, removeStudioItem } from '../data/store.js';
import { getText, listIndexedIds } from '../services/text-index.js';
import { ingestFile, validateFile } from '../services/uploader.js';
import { STUDIO_TOOLS, buildStudioItem } from '../services/studio.js';
import { clearChat } from '../services/chat.js';
import { on } from '../utils/events.js';
import { toast } from '../components/toast.js';
import { openModal } from '../components/modal.js';
import { mountChatView } from '../components/chat-view.js';
import { openStudioItem } from '../components/studio-viewer.js';

// Upload rows survive switching pages while a PDF is still being read.
let uploads = [];

export default {
  id: 'assistant',
  title: 'AI Study Assistant',
  skeleton: 'generic',

  mount(container) {
    const busy = new Set();
    let indexedIds = new Set();
    let destroyed = false;
    let focusId = null;

    container.innerHTML = `
      <header class="page-head">
        <div>
          <h1 class="page-title">Your study notebook</h1>
          <p class="page-sub">Pick your sources, chat with them, and create study material.</p>
        </div>
        <div class="segmented segmented--text nb-tabs" role="group" aria-label="Panels">
          <button type="button" data-tab="sources" aria-pressed="false">Sources</button>
          <button type="button" data-tab="chat" aria-pressed="true">Chat</button>
          <button type="button" data-tab="studio" aria-pressed="false">Studio</button>
        </div>
      </header>

      <div class="notebook" id="notebook" data-view="chat">
        <section class="nb-panel glass" data-pane="sources" aria-labelledby="srcTitle">
          <div class="nb-panel__head"><h2 class="card-title" id="srcTitle">Sources</h2><span class="muted small" id="srcCount"></span></div>
          <div class="src-actions">
            <button type="button" class="btn btn--soft" id="addSources">${icon('plus', 18)}Add sources</button>
            <label class="sr-only" for="nbSubject">Subject for new sources</label>
            <select class="select" id="nbSubject">${SUBJECTS.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('')}</select>
            <input type="file" id="nbFile" accept=".pdf,application/pdf" multiple hidden />
          </div>
          <p class="muted small">${USE_DEMO ? 'PDFs are read in this browser. Nothing is uploaded to a server.' : 'PDFs are sent to your FastAPI server.'} Drop files here too.</p>
          <ul class="upload-list" id="nbUploads" aria-live="polite"></ul>
          <div class="src-selectall">
            <span>Select all</span>
            <label class="check"><input type="checkbox" id="srcAll" aria-label="Select all sources" /><span class="check__box">${icon('check', 14)}</span></label>
          </div>
          <ul class="src-list" id="srcList"></ul>
          <a class="link-btn" href="#/library">Manage in Knowledge Library</a>
        </section>

        <section class="nb-panel glass" data-pane="chat" aria-labelledby="chatTitle">
          <div class="nb-panel__head">
            <h2 class="card-title" id="chatTitle">Chat</h2>
            <button type="button" class="btn btn--ghost btn--sm" id="nbClear">${icon('trash', 16)}Clear conversation</button>
          </div>
          <div id="nbChat"></div>
        </section>

        <section class="nb-panel glass" data-pane="studio" aria-labelledby="studioTitle">
          <div class="nb-panel__head"><h2 class="card-title" id="studioTitle">Studio</h2></div>
          <p class="muted small" id="studioHint"></p>
          <div class="studio-grid" id="studioTiles"></div>
          <h3 class="studio-sub">Saved outputs</h3>
          <ul class="studio-items" id="studioItems"></ul>
        </section>
      </div>`;

    const notebook = $('#notebook', container);
    const chat = mountChatView($('#nbChat', container), { variant: 'page' });

    const showTab = (name) => {
      notebook.dataset.view = name;
      $$('.nb-tabs button', container).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tab === name)));
    };

    /* ------------------------------ Sources ------------------------------ */
    function statusOf(doc) {
      if (indexedIds.has(doc.id)) return 'Indexed';
      return doc.source === 'demo' ? 'Sample, no text' : 'Not indexed';
    }

    function renderSources() {
      const docs = getDocuments();
      const off = new Set(getDeselected());
      const selected = docs.filter((d) => !off.has(d.id)).length;
      $('#srcCount', container).textContent = `${selected} of ${docs.length} selected`;
      const all = $('#srcAll', container);
      all.checked = docs.length > 0 && selected === docs.length;
      all.indeterminate = selected > 0 && selected < docs.length;
      all.disabled = docs.length === 0;

      $('#srcList', container).innerHTML = docs.length
        ? docs
            .map((doc) => {
              const title = escapeHtml(doc.title);
              return `
            <li class="src" data-id="${escapeHtml(doc.id)}">
              <span class="file-badge file-badge--sm" aria-hidden="true">${icon('file', 16)}</span>
              <div class="src__main">
                <p class="src__title">${title}</p>
                <p class="src__meta">${subjectChip(doc.subject)}<span>${statusOf(doc)}${doc.pages ? ` &middot; ${plural(doc.pages, 'page')}` : ''}</span></p>
              </div>
              <label class="check"><input type="checkbox" data-src-toggle aria-label="Use ${title} as a source" ${off.has(doc.id) ? '' : 'checked'} /><span class="check__box">${icon('check', 14)}</span></label>
            </li>`;
            })
            .join('')
        : `<li class="empty empty--flat"><span class="empty__icon">${icon('library', 28)}</span><h3 class="empty__title">No sources yet</h3><p class="muted">Add a PDF to chat with it and create study material.</p></li>`;

      if (focusId) {
        $(`[data-id="${focusId}"] input`, container)?.focus();
        focusId = null;
      }
    }

    function renderUploads() {
      const list = $('#nbUploads', container);
      const finished = uploads.some((u) => u.status === 'done' || u.status === 'error');
      list.innerHTML =
        uploads
          .map((u) => {
            const busyRow = u.status === 'uploading' || u.status === 'analysing';
            const text =
              u.status === 'error' ? u.error : u.status === 'uploading' ? `${USE_DEMO ? 'Adding' : 'Uploading'}... ${u.progress}%` : u.status === 'analysing' ? `Reading the PDF... ${u.progress}%` : u.note ? `Added. ${u.note}` : 'Added and indexed';
            return `
          <li class="upload upload--${u.status}" data-upload="${u.id}">
            <span class="upload__icon">${icon(u.status === 'error' ? 'alert' : u.status === 'done' ? 'checkCircle' : 'file', 18)}</span>
            <div class="upload__main">
              <p class="upload__name">${escapeHtml(u.name)}</p>
              ${busyRow ? `<div class="progress" role="progressbar" aria-label="Progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${u.progress}"><span class="progress__bar"></span></div>` : ''}
              <p class="upload__status">${escapeHtml(text)}</p>
            </div>
          </li>`;
          })
          .join('') + (finished ? '<li class="upload-clear"><button type="button" class="link-btn" data-clear-uploads>Clear list</button></li>' : '');
      uploads.forEach((u) => $(`[data-upload="${u.id}"] .progress`, list)?.style.setProperty('--value', `${u.progress}%`));
    }

    function updateUploadRow(item) {
      const row = $(`[data-upload="${item.id}"]`, container);
      if (!row) return;
      $('.progress', row)?.style.setProperty('--value', `${item.progress}%`);
      const status = $('.upload__status', row);
      if (status) status.textContent = item.status === 'uploading' ? `${USE_DEMO ? 'Adding' : 'Uploading'}... ${item.progress}%` : `Reading the PDF... ${item.progress}%`;
    }

    async function refreshIndexed() {
      indexedIds = new Set(await listIndexedIds());
      if (destroyed) return;
      renderSources();
      renderStudio();
    }

    async function handleFiles(fileList) {
      const subject = $('#nbSubject', container).value;
      const files = [...fileList];
      $('#nbFile', container).value = '';
      const valid = files.filter((file) => {
        const problem = validateFile(file);
        if (!problem) return true;
        uploads.push({ id: uid('up'), name: file.name, status: 'error', error: problem, progress: 0 });
        toast(`${file.name}: ${problem}`, { type: 'error' });
        return false;
      });
      renderUploads();

      for (const file of valid) {
        const item = { id: uid('up'), name: file.name, status: 'uploading', progress: 0, error: '', note: '' };
        uploads.push(item);
        renderUploads();
        try {
          const { note } = await ingestFile(file, subject, {
            onStage: (stage, percent) => {
              const changedStage = item.status !== stage;
              item.status = stage;
              item.progress = percent;
              if (changedStage) renderUploads();
              else updateUploadRow(item);
            },
          });
          item.note = note ? `No quiz: ${note}` : '';
          item.status = 'done';
          toast(`${file.name} added`);
        } catch (err) {
          item.status = 'error';
          item.error = err.message;
          toast(`${file.name}: ${err.message}`, { type: 'error' });
        }
        renderUploads();
        if (!destroyed) await refreshIndexed();
      }
    }

    /* ------------------------------- Studio ------------------------------ */
    function renderStudio() {
      const n = getSelectedDocs().length;
      $('#studioHint', container).textContent = n ? `Create from ${plural(n, 'selected source')}. Results are built from your PDFs' own text.` : 'Select at least one source to create study material.';

      $('#studioTiles', container).innerHTML = STUDIO_TOOLS.map((tool) => {
        const working = busy.has(tool.id);
        return `
        <button type="button" class="studio-tile ${tool.live ? '' : 'is-backend'}" data-tool="${tool.id}" ${working ? 'disabled aria-busy="true"' : ''}>
          <span class="studio-tile__icon">${icon(tool.icon, 20)}</span>
          <span class="studio-tile__label">${working ? 'Creating...' : tool.label}</span>
          ${tool.live ? '' : '<span class="badge">Backend</span>'}
        </button>`;
      }).join('');

      const items = getStudioItems();
      $('#studioItems', container).innerHTML = items.length
        ? items
            .map((item) => {
              const tool = STUDIO_TOOLS.find((t) => t.id === item.type);
              return `
            <li class="studio-item" data-item="${item.id}">
              <button type="button" class="studio-item__open" data-open-item="${item.id}">
                <span class="studio-item__icon">${icon(tool?.icon ?? 'file', 18)}</span>
                <span><span class="studio-item__title">${escapeHtml(item.title)}</span><span class="studio-item__meta">${plural(item.sourceCount, 'source')} &middot; ${timeAgo(item.createdAt)}</span></span>
              </button>
              <button type="button" class="btn btn--icon btn--ghost btn--sm btn--danger-ghost" data-del-item="${item.id}" aria-label="Delete ${escapeHtml(item.title)}">${icon('trash', 16)}</button>
            </li>`;
            })
            .join('')
        : '<li class="muted small">Nothing yet. Pick a tool above.</li>';
    }

    async function runTool(id) {
      const tool = STUDIO_TOOLS.find((t) => t.id === id);
      if (!tool.live) {
        openModal({
          title: tool.label,
          size: 'sm',
          body: `<p class="modal__text">${escapeHtml(tool.why)}</p><p class="notice notice--info">${icon('info', 18)}<span>The other tools here work without a backend.</span></p>`,
          footer: '<button type="button" class="btn btn--primary" data-close>Got it</button>',
        });
        return;
      }
      const docs = getSelectedDocs();
      if (!docs.length) {
        toast('Select at least one source first.', { type: 'info' });
        return;
      }
      busy.add(id);
      renderStudio();
      try {
        const entries = [];
        for (const doc of docs) {
          const pages = await getText(doc.id);
          if (pages) entries.push({ doc, pages });
        }
        if (!entries.length) throw new Error('None of the selected sources has readable text. Select a PDF you added, since sample documents have no text.');
        const saved = addStudioItem(buildStudioItem(id, entries));
        toast(`${tool.label} ready`);
        openStudioItem(saved);
      } catch (err) {
        toast(err.message, { type: 'error' });
      } finally {
        busy.delete(id);
        if (!destroyed) renderStudio();
      }
    }

    /* ------------------------------- Events ------------------------------ */
    $('#addSources', container).addEventListener('click', () => $('#nbFile', container).click());
    $('#nbFile', container).addEventListener('change', (e) => e.target.files.length && handleFiles(e.target.files));

    const sources = $('[data-pane="sources"]', container);
    ['dragenter', 'dragover'].forEach((type) => sources.addEventListener(type, (e) => { e.preventDefault(); sources.classList.add('is-dragover'); }));
    ['dragleave', 'drop'].forEach((type) =>
      sources.addEventListener(type, (e) => {
        e.preventDefault();
        if (type === 'drop' || !sources.contains(e.relatedTarget)) sources.classList.remove('is-dragover');
      }),
    );
    sources.addEventListener('drop', (e) => e.dataTransfer?.files?.length && handleFiles(e.dataTransfer.files));
    const stopDefault = (e) => e.preventDefault();
    window.addEventListener('dragover', stopDefault);
    window.addEventListener('drop', stopDefault);

    $('#srcAll', container).addEventListener('change', (e) => setDeselected(e.target.checked ? [] : getDocuments().map((d) => d.id)));

    container.addEventListener('change', (e) => {
      const box = e.target.closest('[data-src-toggle]');
      if (!box) return;
      const id = box.closest('.src').dataset.id;
      focusId = id;
      const off = new Set(getDeselected());
      if (box.checked) off.delete(id);
      else off.add(id);
      setDeselected([...off]);
    });

    container.addEventListener('click', (e) => {
      const tab = e.target.closest('[data-tab]');
      if (tab) {
        showTab(tab.dataset.tab);
        return;
      }
      if (e.target.closest('[data-clear-uploads]')) {
        uploads = uploads.filter((u) => u.status === 'uploading' || u.status === 'analysing');
        renderUploads();
        return;
      }
      const toolBtn = e.target.closest('[data-tool]');
      if (toolBtn) {
        runTool(toolBtn.dataset.tool);
        return;
      }
      const open = e.target.closest('[data-open-item]');
      if (open) {
        const item = getStudioItems().find((i) => i.id === open.dataset.openItem);
        if (item) openStudioItem(item);
        return;
      }
      const del = e.target.closest('[data-del-item]');
      if (del) {
        removeStudioItem(del.dataset.delItem);
        toast('Output deleted');
      }
    });

    $('#nbClear', container).addEventListener('click', () => {
      clearChat();
      toast('Conversation cleared');
    });

    const offs = [
      on('data:changed', refreshIndexed),
      on('focus:chat', () => {
        showTab('chat');
        chat.focus();
      }),
    ];

    renderSources();
    renderUploads();
    renderStudio();
    refreshIndexed();

    return () => {
      destroyed = true;
      offs.forEach((off) => off());
      chat.destroy();
      window.removeEventListener('dragover', stopDefault);
      window.removeEventListener('drop', stopDefault);
    };
  },
};
