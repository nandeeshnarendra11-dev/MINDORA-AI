// Study Workspace: NotebookLM-inspired three-panel notebook
// [Sources & Chat History] | [Centre Study Chat] | [AI Studio]
import { icon, weissNotebookSymbol } from '../utils/icons.js';
import { escapeHtml, uid, $, $$ } from '../utils/dom.js';
import { subjectChip, normalizeTags, timeAgo, plural } from '../utils/format.js';
import {
  getSettings,
  updateSettings,
  getActiveNotebookId,
  getActiveNotebook,
  getNotebookDocs,
  getNotebookDeselected,
  setNotebookDeselected,
  getNotebookSelectedDocs,
  getThreads,
  getActiveThread,
  updateThread,
  deleteThread,
  getStudioItems,
  addStudioItem,
  removeStudioItem,
  getAiProvider,
} from '../data/store.js';
import { getText, listIndexedIds } from '../services/text-index.js';
import { ingestFile, validateFile } from '../services/uploader.js';
import { STUDIO_TOOLS, buildStudioItem } from '../services/studio.js';
import { clearChat, startNewChat, switchThread } from '../services/chat.js';
import { mountAiSelector, getCachedWeissHealth } from '../services/ai-provider.js';
import { api } from '../services/api.js';
import { on } from '../utils/events.js';
import { toast } from '../components/toast.js';
import { openModal, confirmModal } from '../components/modal.js';
import { openDocument, openDocTagsModal, getLocalFile } from '../components/doc-viewer.js';
import { openNotebookModal, openLinkSourcesModal } from '../components/notebook-modal.js';
import { mountChatView } from '../components/chat-view.js';
import { openStudioItem } from '../components/studio-viewer.js';
import { openStudioCustomizeModal } from '../components/studio-customize-modal.js';

let uploads = [];

function openRenameThreadModal(thread) {
  openModal({
    title: 'Rename conversation',
    size: 'sm',
    body: `
      <form class="form" id="renameThreadForm">
        <div class="field">
          <label for="threadTitleInput">Conversation title</label>
          <input class="input" id="threadTitleInput" maxlength="80" required value="${escapeHtml(thread.title)}" />
        </div>
      </form>`,
    footer: `
      <button type="button" class="btn btn--ghost" data-close>Cancel</button>
      <button type="submit" form="renameThreadForm" class="btn btn--primary">Save</button>`,
    onMount: (el, modal) => {
      const input = $('#threadTitleInput', el);
      input.focus();
      input.select();
      $('#renameThreadForm', el).addEventListener('submit', (e) => {
        e.preventDefault();
        const title = input.value.trim();
        if (!title) return;
        updateThread(thread.id, { title });
        toast('Conversation renamed');
        modal.close();
      });
    },
  });
}

export default {
  id: 'assistant',
  title: 'Study Workspace',
  skeleton: 'generic',

  mount(container) {
    const busy = new Set();
    let indexedIds = new Set();
    let destroyed = false;
    let focusId = null;
    let leftTab = 'sources'; // 'sources' | 'history'
    let historyQuery = '';
    let lastNbId = getActiveNotebookId();

    const initialSettings = getSettings();
    let sourcesCollapsed = Boolean(initialSettings.sourcesPanelCollapsed);
    let studioCollapsed = Boolean(initialSettings.studioPanelCollapsed);

    container.innerHTML = `
      <header class="nb-workspace-bar glass">
        <div class="nb-workspace-bar__left">
          <span class="nb-workspace-bar__symbol" aria-hidden="true">${weissNotebookSymbol(34)}</span>
          <div class="nb-workspace-bar__titles">
            <div class="nb-workspace-bar__title-row">
              <h1 class="nb-workspace-bar__title" id="wsNbTitle"></h1>
              <button type="button" class="btn btn--icon btn--ghost btn--sm" id="wsRenameNb" aria-label="Rename notebook">${icon('edit', 15)}</button>
            </div>
            <p class="nb-workspace-bar__meta" id="wsNbMeta"></p>
          </div>
        </div>

        <div class="nb-workspace-bar__actions">
          <div class="segmented segmented--text nb-tabs" role="group" aria-label="Panels">
            <button type="button" data-tab="sources" aria-pressed="false">Sources &amp; Chats</button>
            <button type="button" data-tab="chat" aria-pressed="true">Chat</button>
            <button type="button" data-tab="studio" aria-pressed="false">Studio</button>
          </div>
          <button type="button" class="btn btn--soft btn--sm nb-panel-toggle" id="toggleSourcesBtn" aria-pressed="${!sourcesCollapsed}">
            ${icon('panelLeft', 16)}<span class="nb-toggle-label">Sources</span>
          </button>
          <button type="button" class="btn btn--soft btn--sm" id="wsUploadPdfBtn" title="Upload a PDF to this notebook">
            ${icon('upload', 15)}<span>Upload PDF</span>
          </button>
          <button type="button" class="btn btn--primary btn--sm" id="wsNewChat">
            ${icon('plus', 16)}<span>New chat</span>
          </button>
          <button type="button" class="btn btn--soft btn--sm nb-panel-toggle" id="toggleStudioBtn" aria-pressed="${!studioCollapsed}">
            ${icon('panelRight', 16)}<span class="nb-toggle-label">AI Studio</span>
          </button>
        </div>
      </header>

      <div class="notebook" id="notebook" data-view="chat">
        <section class="nb-panel glass" data-pane="sources" aria-label="Notebook sources and chat history">
          <div class="nb-left-switch" role="tablist" aria-label="Sources and chat history">
            <button type="button" class="nb-left-tab" role="tab" data-left-tab="sources" aria-selected="true">
              ${icon('library', 15)}<span>Sources</span><span class="nb-tab-count" id="srcTabCount">0</span>
            </button>
            <button type="button" class="nb-left-tab" role="tab" data-left-tab="history" aria-selected="false">
              ${icon('messageSquare', 15)}<span>Chats</span><span class="nb-tab-count" id="histTabCount">0</span>
            </button>
          </div>

          <div class="nb-left-pane" id="paneSources">
            <div class="src-actions">
              <button type="button" class="btn btn--primary btn--sm" id="addSources">${icon('plus', 16)}Add PDF</button>
              <button type="button" class="btn btn--soft btn--sm" id="linkSources">${icon('library', 15)}Library</button>
              <input type="file" id="nbFile" accept=".pdf,application/pdf" multiple hidden />
            </div>
            <div class="src-upload-opts">
              <label class="sr-only" for="nbUploadTags">Optional custom tags for uploaded PDFs</label>
              <input class="input input--sm" id="nbUploadTags" maxlength="80" placeholder="Optional tags (e.g. ml, chapter-3)" />
              <label class="src-autotag" title="Automatically suggest topic tags from PDF content">
                <input type="checkbox" id="nbAutoTopics" checked />
                <span>Auto-tag topics</span>
              </label>
            </div>
            <ul class="upload-list" id="nbUploads" aria-live="polite"></ul>
            <div class="src-selectall">
              <span>Select all (<span id="srcCount">0</span>)</span>
              <label class="check"><input type="checkbox" id="srcAll" aria-label="Select all sources" /><span class="check__box">${icon('check', 14)}</span></label>
            </div>
            <ul class="src-list" id="srcList"></ul>
          </div>

          <div class="nb-left-pane" id="paneHistory" hidden>
            <div class="hist-actions">
              <button type="button" class="btn btn--primary btn--sm hist-new-btn" id="histNewChat">${icon('plus', 16)}New chat in notebook</button>
              <div class="sb-search hist-search">
                <span class="sb-search__icon">${icon('search', 14)}</span>
                <label class="sr-only" for="histSearchInput">Search conversation history</label>
                <input id="histSearchInput" type="search" placeholder="Search chat history..." autocomplete="off" />
              </div>
            </div>
            <ul class="hist-list" id="histList" aria-label="Notebook conversations"></ul>
          </div>
        </section>

        <section class="nb-panel nb-panel--chat glass" data-pane="chat" aria-labelledby="chatThreadTitle">
          <div class="nb-panel__head nb-chat-head">
            <div class="nb-chat-head__info">
              <h2 class="nb-chat-head__title" id="chatThreadTitle">Conversation</h2>
              <div class="nb-source-pills" id="nbSourcePills" aria-label="Active notebook documents"></div>
            </div>
            <div class="nb-chat-head__btns">
              <div id="wsAiSwitch"></div>
              <button type="button" class="btn btn--ghost btn--sm" id="nbClear">${icon('trash', 15)}Clear</button>
            </div>
          </div>
          <div id="nbChat"></div>
        </section>

        <section class="nb-panel glass" data-pane="studio" aria-labelledby="studioTitle">
          <div class="nb-panel__head">
            <h2 class="card-title" id="studioTitle">AI Studio</h2>
            <button type="button" class="btn btn--icon btn--ghost btn--sm nb-studio-collapse" id="studioCollapseBtn" aria-label="Collapse AI Studio panel">${icon('chevronRight', 18)}</button>
          </div>
          <p class="muted small" id="studioHint"></p>
          <div class="studio-grid" id="studioTiles"></div>
          <h3 class="studio-sub">Notebook outputs</h3>
          <ul class="studio-items" id="studioItems"></ul>
        </section>
      </div>`;

    const notebookEl = $('#notebook', container);
    const chat = mountChatView($('#nbChat', container), {
      variant: 'page',
      getNotebookId: () => getActiveNotebookId(),
    });
    const unmountAiSwitch = mountAiSelector($('#wsAiSwitch', container), { compact: true, showDetails: true });

    const applyPanelVisibility = () => {
      notebookEl.classList.toggle('is-sources-collapsed', sourcesCollapsed);
      notebookEl.classList.toggle('is-studio-collapsed', studioCollapsed);
      $('#toggleSourcesBtn', container).setAttribute('aria-pressed', String(!sourcesCollapsed));
      $('#toggleStudioBtn', container).setAttribute('aria-pressed', String(!studioCollapsed));
    };

    const showTab = (name) => {
      notebookEl.dataset.view = name;
      $$('.nb-tabs button', container).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tab === name)));
    };

    const showLeftTab = (tab) => {
      leftTab = tab;
      $$('[data-left-tab]', container).forEach((b) => b.setAttribute('aria-selected', String(b.dataset.leftTab === tab)));
      $('#paneSources', container).hidden = tab !== 'sources';
      $('#paneHistory', container).hidden = tab !== 'history';
    };

    function statusOf(doc) {
      if (indexedIds.has(doc.id)) return 'Indexed PDF';
      return doc.source === 'demo' ? 'Starter note' : 'PDF';
    }

    function renderHeaderAndChatMeta() {
      const nb = getActiveNotebook();
      if (!nb) return;
      const docs = getNotebookDocs(nb.id);
      const selected = getNotebookSelectedDocs(nb.id);
      const thread = getActiveThread(nb.id);

      const nbTags = (nb.tags || []).slice(0, 3).map((t) => `<span class="nb-meta-tag">#${escapeHtml(t)}</span>`).join('');
      $('#wsNbTitle', container).textContent = nb.title;
      $('#wsNbMeta', container).innerHTML = `
        ${nb.subject ? subjectChip(nb.subject) : ''}
        ${nbTags}
        <span>${plural(docs.length, 'source')}</span>
        <span>&middot;</span>
        <span>Last opened ${timeAgo(nb.lastAccessedAt || nb.updatedAt)}</span>`;

      if (nb.id !== lastNbId) {
        lastNbId = nb.id;
      }

      $('#chatThreadTitle', container).textContent = thread?.title || 'Conversation';
      $('#nbSourcePills', container).innerHTML = selected.length
        ? selected
            .slice(0, 4)
            .map(
              (d) =>
                `<button type="button" class="nb-source-pill" data-open-doc="${escapeHtml(d.id)}" title="Open ${escapeHtml(d.title)}">${icon('file', 12)}<span>${escapeHtml(d.title)}</span></button>`,
            )
            .join('') + (selected.length > 4 ? `<span class="nb-source-more">+${selected.length - 4} more</span>` : '')
        : '<span class="muted small">General AI mode (no PDF required)</span>';
    }

    function renderSources() {
      const nb = getActiveNotebook();
      if (!nb) return;
      const docs = getNotebookDocs(nb.id);
      const off = new Set(getNotebookDeselected(nb.id));
      const selected = docs.filter((d) => !off.has(d.id)).length;

      $('#srcTabCount', container).textContent = String(docs.length);
      $('#srcCount', container).textContent = `${selected}/${docs.length}`;
      const all = $('#srcAll', container);
      all.checked = docs.length > 0 && selected === docs.length;
      all.indeterminate = selected > 0 && selected < docs.length;
      all.disabled = docs.length === 0;

      $('#srcList', container).innerHTML = docs.length
        ? docs
            .map((doc) => {
              const title = escapeHtml(doc.title);
              const tagList = (doc.tags || []).slice(0, 3);
              const tagsText = tagList.length ? tagList.map((t) => `#${escapeHtml(t)}`).join(' ') : 'Add tags';
              return `
            <li class="src" data-id="${escapeHtml(doc.id)}">
              <button type="button" class="src__preview" data-open-doc="${escapeHtml(doc.id)}" title="Preview ${title}">
                <span class="file-badge file-badge--sm" aria-hidden="true">${icon('file', 16)}</span>
              </button>
              <div class="src__main">
                <button type="button" class="src__title-btn" data-open-doc="${escapeHtml(doc.id)}">${title}</button>
                <p class="src__meta">
                  ${doc.subject ? subjectChip(doc.subject) : ''}
                  <span>${statusOf(doc)}${doc.pages ? ` &middot; ${plural(doc.pages, 'page')}` : ''}</span>
                  <button type="button" class="src__tags-btn" data-edit-tags="${escapeHtml(doc.id)}" title="Edit or remove topic tags">${tagsText}</button>
                </p>
              </div>
              <label class="check"><input type="checkbox" data-src-toggle aria-label="Use ${title} as a source" ${off.has(doc.id) ? '' : 'checked'} /><span class="check__box">${icon('check', 14)}</span></label>
            </li>`;
            })
            .join('')
        : `<li class="empty empty--flat"><span class="empty__icon">${icon('library', 26)}</span><h3 class="empty__title">No sources in this notebook</h3><p class="muted small">Add any PDF or link documents from your Knowledge Library.</p></li>`;

      if (focusId) {
        $(`[data-id="${focusId}"] input`, container)?.focus();
        focusId = null;
      }
    }

    function renderHistory() {
      const nb = getActiveNotebook();
      if (!nb) return;
      const allThreads = getThreads(nb.id);
      const activeThread = getActiveThread(nb.id);
      $('#histTabCount', container).textContent = String(allThreads.length);

      const q = historyQuery.trim().toLowerCase();
      const filtered = q
        ? allThreads.filter(
            (t) =>
              t.title.toLowerCase().includes(q) ||
              (t.messages || []).some((m) => (m.text || (m.answer || []).join(' ')).toLowerCase().includes(q)),
          )
        : allThreads;

      $('#histList', container).innerHTML = filtered.length
        ? filtered
            .map((t) => {
              const active = activeThread && t.id === activeThread.id;
              const msgCount = (t.messages || []).length;
              return `
              <li class="hist-item ${active ? 'is-active' : ''}" data-thread="${escapeHtml(t.id)}">
                <button type="button" class="hist-item__open" data-open-thread="${escapeHtml(t.id)}">
                  <span class="hist-item__icon">${icon('messageSquare', 15)}</span>
                  <span class="hist-item__text">
                    <span class="hist-item__title">${escapeHtml(t.title || 'New conversation')}</span>
                    <span class="hist-item__meta">${plural(msgCount, 'message')} &middot; ${timeAgo(t.updatedAt)}</span>
                  </span>
                </button>
                <div class="hist-item__actions">
                  <button type="button" class="btn btn--icon btn--ghost btn--sm" data-rename-thread="${escapeHtml(t.id)}" aria-label="Rename conversation">${icon('edit', 14)}</button>
                  <button type="button" class="btn btn--icon btn--ghost btn--sm btn--danger-ghost" data-del-thread="${escapeHtml(t.id)}" aria-label="Delete conversation">${icon('trash', 14)}</button>
                </div>
              </li>`;
            })
            .join('')
        : `<li class="empty empty--flat"><p class="muted small">${q ? 'No matching conversations found.' : 'Start your first conversation in this notebook.'}</p></li>`;
    }

    function renderUploads() {
      const list = $('#nbUploads', container);
      const finished = uploads.some((u) => u.status === 'done' || u.status === 'error');
      list.innerHTML =
        uploads
          .map((u) => {
            const busyRow = u.status === 'uploading' || u.status === 'analysing';
            const text =
              u.status === 'error'
                ? u.error
                : u.status === 'uploading'
                  ? `Adding... ${u.progress}%`
                  : u.status === 'analysing'
                    ? `Reading PDF & building quiz... ${u.progress}%`
                    : u.note
                      ? `Added. ${u.note}`
                      : 'Added and indexed';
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
      if (status) status.textContent = item.status === 'uploading' ? `Adding... ${item.progress}%` : `Reading PDF & building quiz... ${item.progress}%`;
    }

    async function refreshIndexed() {
      indexedIds = new Set(await listIndexedIds());
      if (destroyed) return;
      renderHeaderAndChatMeta();
      renderSources();
      renderHistory();
      renderStudio();
    }

    async function handleFiles(fileList) {
      const nb = getActiveNotebook();
      const tagInputEl = $('#nbUploadTags', container);
      const customTags = normalizeTags(tagInputEl?.value || '');
      const autoTopics = $('#nbAutoTopics', container)?.checked ?? true;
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
          const { note, detectedTags } = await ingestFile(file, {
            subject: null,
            tags: customTags,
            autoTopics,
            notebookId: nb?.id ?? null,
            onStage: (stage, percent) => {
              const changedStage = item.status !== stage;
              item.status = stage;
              item.progress = percent;
              if (changedStage) renderUploads();
              else updateUploadRow(item);
            },
          });
          if (detectedTags?.length) {
            item.note = `Topics: ${detectedTags.map((t) => `#${t}`).join(' ')}`;
            toast(`${file.name} added to notebook`);
          } else if (note) {
            item.note = `Quiz skipped (${note})`;
            toast(`${file.name} added — ${note}`, { type: 'error' });
          } else {
            item.note = '';
            toast(`${file.name} added to notebook`);
          }
          item.status = 'done';
        } catch (err) {
          item.status = 'error';
          item.error = err.message;
          toast(`${file.name}: ${err.message}`, { type: 'error' });
        }
        renderUploads();
        if (!destroyed) await refreshIndexed();
      }
      if (valid.length && tagInputEl) tagInputEl.value = '';
    }

    function renderStudio() {
      const nb = getActiveNotebook();
      const n = nb ? getNotebookSelectedDocs(nb.id).length : 0;
      const provider = getAiProvider();
      const weissH = getCachedWeissHealth();
      const engineLabel =
        provider === 'weiss'
          ? weissH?.running
            ? `${weissH.model?.name || 'MINDORA LLM'} (${weissH.model?.version || 'local'})`
            : 'MINDORA AI (local server not running)'
          : 'Gemini AI';
      $('#studioHint', container).textContent = n
        ? `Generate study tools with ${engineLabel} from ${plural(n, 'selected source')}.`
        : 'Select at least one source in this notebook to run AI Studio.';

      $('#studioTiles', container).innerHTML = STUDIO_TOOLS.map((tool) => {
        const working = busy.has(tool.id);
        return `
        <button type="button" class="studio-tile" data-tool="${tool.id}" ${working ? 'disabled aria-busy="true"' : ''}>
          <span class="studio-tile__icon">${icon(tool.icon, 19)}</span>
          <span class="studio-tile__label">${working ? 'Creating...' : tool.label}</span>
        </button>`;
      }).join('');

      const items = getStudioItems(nb?.id ?? null);
      $('#studioItems', container).innerHTML = items.length
        ? items
            .map((item) => {
              const tool = STUDIO_TOOLS.find((t) => t.id === item.type);
              return `
            <li class="studio-item" data-item="${item.id}">
              <button type="button" class="studio-item__open" data-open-item="${item.id}">
                <span class="studio-item__icon">${icon(tool?.icon ?? 'file', 17)}</span>
                <span><span class="studio-item__title">${escapeHtml(item.title)}</span><span class="studio-item__meta">${plural(item.sourceCount, 'source')} &middot; ${timeAgo(item.createdAt)}</span></span>
              </button>
              <button type="button" class="btn btn--icon btn--ghost btn--sm btn--danger-ghost" data-del-item="${item.id}" aria-label="Delete ${escapeHtml(item.title)}">${icon('trash', 15)}</button>
            </li>`;
            })
            .join('')
        : '<li class="muted small">No generated outputs in this notebook yet.</li>';
    }

    async function runTool(id) {
      const nb = getActiveNotebook();
      if (!nb) return;
      const tool = STUDIO_TOOLS.find((t) => t.id === id);
      const docs = getNotebookSelectedDocs(nb.id);
      if (!docs.length) {
        toast('Select at least one source in this notebook first.', { type: 'info' });
        return;
      }

      const custom = await openStudioCustomizeModal({ tool, docs });
      if (!custom) return;

      const chosenDocs = docs.filter((d) => custom.selectedDocIds.includes(d.id));
      if (!chosenDocs.length) {
        toast('Select at least one source to generate.', { type: 'info' });
        return;
      }

      busy.add(id);
      renderStudio();
      try {
        const entries = [];
        for (const doc of chosenDocs) {
          const localFile = getLocalFile(doc.id);
          let pages = localFile ? await api.ensureDocumentText(doc, localFile) : await getText(doc.id);
          entries.push({ doc, pages: pages ?? [] });
        }
        const built = await buildStudioItem(id, entries, {
          notebookId: nb.id,
          format: custom.format,
          language: custom.language,
          length: custom.length,
          difficulty: custom.difficulty,
          focus: custom.focus,
        });
        const saved = addStudioItem(built);
        toast(`${tool.label} ready (${custom.language})`);
        openStudioItem(saved);
      } catch (err) {
        toast(err.message, { type: 'error' });
      } finally {
        busy.delete(id);
        if (!destroyed) renderStudio();
      }
    }

    // Bindings
    applyPanelVisibility();

    $('#toggleSourcesBtn', container).addEventListener('click', () => {
      sourcesCollapsed = !sourcesCollapsed;
      updateSettings({ sourcesPanelCollapsed: sourcesCollapsed });
      applyPanelVisibility();
    });
    const toggleStudio = () => {
      studioCollapsed = !studioCollapsed;
      updateSettings({ studioPanelCollapsed: studioCollapsed });
      applyPanelVisibility();
    };
    $('#toggleStudioBtn', container).addEventListener('click', toggleStudio);
    $('#studioCollapseBtn', container).addEventListener('click', toggleStudio);

    $('#wsRenameNb', container).addEventListener('click', () => {
      const nb = getActiveNotebook();
      if (nb) openNotebookModal({ notebook: nb });
    });

    const triggerNewChat = () => {
      const nbId = getActiveNotebookId();
      if (!nbId) return;
      startNewChat(nbId);
      showTab('chat');
      chat.refresh();
      chat.focus();
      toast('Started a new conversation');
    };
    $('#wsNewChat', container).addEventListener('click', triggerNewChat);
    $('#histNewChat', container).addEventListener('click', triggerNewChat);

    $('#histSearchInput', container).addEventListener('input', (e) => {
      historyQuery = e.target.value;
      renderHistory();
    });

    const openNotebookUploadPicker = () => {
      if (sourcesCollapsed) {
        sourcesCollapsed = false;
        updateSettings({ sourcesPanelCollapsed: false });
        applyPanelVisibility();
      }
      showTab('sources');
      showLeftTab('sources');
      $('#nbFile', container).click();
    };

    $('#wsUploadPdfBtn', container).addEventListener('click', openNotebookUploadPicker);
    $('#addSources', container).addEventListener('click', openNotebookUploadPicker);
    $('#linkSources', container).addEventListener('click', () => {
      const nbId = getActiveNotebookId();
      if (nbId) openLinkSourcesModal(nbId);
    });
    $('#nbFile', container).addEventListener('change', (e) => e.target.files.length && handleFiles(e.target.files));

    const sourcesPane = $('[data-pane="sources"]', container);
    ['dragenter', 'dragover'].forEach((type) =>
      sourcesPane.addEventListener(type, (e) => {
        e.preventDefault();
        sourcesPane.classList.add('is-dragover');
      }),
    );
    ['dragleave', 'drop'].forEach((type) =>
      sourcesPane.addEventListener(type, (e) => {
        e.preventDefault();
        if (type === 'drop' || !sourcesPane.contains(e.relatedTarget)) sourcesPane.classList.remove('is-dragover');
      }),
    );
    sourcesPane.addEventListener('drop', (e) => e.dataTransfer?.files?.length && handleFiles(e.dataTransfer.files));
    const stopDefault = (e) => e.preventDefault();
    window.addEventListener('dragover', stopDefault);
    window.addEventListener('drop', stopDefault);

    $('#srcAll', container).addEventListener('change', (e) => {
      const nbId = getActiveNotebookId();
      if (!nbId) return;
      setNotebookDeselected(nbId, e.target.checked ? [] : getNotebookDocs(nbId).map((d) => d.id));
    });

    container.addEventListener('change', (e) => {
      const box = e.target.closest('[data-src-toggle]');
      if (!box) return;
      const nbId = getActiveNotebookId();
      if (!nbId) return;
      const id = box.closest('.src').dataset.id;
      focusId = id;
      const off = new Set(getNotebookDeselected(nbId));
      if (box.checked) off.delete(id);
      else off.add(id);
      setNotebookDeselected(nbId, [...off]);
    });

    container.addEventListener('click', async (e) => {
      const tab = e.target.closest('[data-tab]');
      if (tab) {
        showTab(tab.dataset.tab);
        return;
      }
      const ltab = e.target.closest('[data-left-tab]');
      if (ltab) {
        showLeftTab(ltab.dataset.leftTab);
        return;
      }
      const editTagsBtn = e.target.closest('[data-edit-tags]');
      if (editTagsBtn) {
        openDocTagsModal(editTagsBtn.dataset.editTags);
        return;
      }
      const docTrigger = e.target.closest('[data-open-doc]');
      if (docTrigger) {
        const nbId = getActiveNotebookId();
        const doc = getNotebookDocs(nbId).find((d) => d.id === docTrigger.dataset.openDoc);
        if (doc) openDocument(doc);
        return;
      }
      const threadOpen = e.target.closest('[data-open-thread]');
      if (threadOpen) {
        const nbId = getActiveNotebookId();
        switchThread(nbId, threadOpen.dataset.openThread);
        showTab('chat');
        chat.refresh();
        return;
      }
      const threadRename = e.target.closest('[data-rename-thread]');
      if (threadRename) {
        const nbId = getActiveNotebookId();
        const t = getThreads(nbId).find((x) => x.id === threadRename.dataset.renameThread);
        if (t) openRenameThreadModal(t);
        return;
      }
      const threadDel = e.target.closest('[data-del-thread]');
      if (threadDel) {
        const nbId = getActiveNotebookId();
        const t = getThreads(nbId).find((x) => x.id === threadDel.dataset.delThread);
        if (!t) return;
        const ok = await confirmModal({
          title: 'Delete conversation?',
          message: `"${t.title}" will be permanently removed from this notebook's chat history.`,
          confirmLabel: 'Delete',
          danger: true,
        });
        if (ok) {
          deleteThread(t.id);
          toast('Conversation deleted');
        }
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
      clearChat(getActiveNotebookId());
      toast('Conversation cleared');
    });

    const offs = [
      on('data:changed', refreshIndexed),
      on('chat:changed', () => {
        renderHeaderAndChatMeta();
        renderHistory();
      }),
      on('focus:chat', () => {
        showTab('chat');
        chat.focus();
      }),
      on('focus:notebook-upload', openNotebookUploadPicker),
      on('focus:notebook-link', () => {
        const nbId = getActiveNotebookId();
        if (nbId) openLinkSourcesModal(nbId);
      }),
      on('ai-provider:changed', renderStudio),
    ];

    renderHeaderAndChatMeta();
    renderSources();
    renderHistory();
    renderUploads();
    renderStudio();
    refreshIndexed();

    return () => {
      destroyed = true;
      offs.forEach((off) => off());
      unmountAiSwitch();
      chat.destroy();
      window.removeEventListener('dragover', stopDefault);
      window.removeEventListener('drop', stopDefault);
    };
  },
};
