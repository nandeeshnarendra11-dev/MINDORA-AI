import { icon } from '../utils/icons.js';
import { escapeHtml, uid, $, $$ } from '../utils/dom.js';
import { subjectChip, subjectName, timeAgo, formatBytes, plural } from '../utils/format.js';
import { SUBJECTS, MAX_UPLOAD_MB } from '../config.js';
import { api, USE_DEMO } from '../services/api.js';
import { getDocuments, getSettings, updateSettings, setDocuments, addDocument, removeDocument, getGeneratedQuizzes } from '../data/store.js';
import { analyzeDocument, isAnalysing } from '../services/analyze.js';
import { ingestFile, validateFile } from '../services/uploader.js';
import { on, emit, ui } from '../utils/events.js';
import { toast } from '../components/toast.js';
import { confirmModal } from '../components/modal.js';
import { skeletonCards } from '../components/skeleton.js';
import { openDocument, registerLocalFile, forgetLocalFile, getLocalFile } from '../components/doc-viewer.js';

// Upload rows live outside mount() so they survive a page switch while uploading.
let uploads = [];

function quizButton(doc, quiz) {
  if (isAnalysing(doc.id)) return `<button type="button" class="btn btn--soft btn--sm" data-quiz disabled>${icon('retry', 16)}Analysing...</button>`;
  if (quiz) return `<button type="button" class="btn btn--primary btn--sm" data-quiz>${icon('quiz', 16)}Take quiz</button>`;
  return `<button type="button" class="btn btn--soft btn--sm" data-quiz>${icon('sparkles', 16)}Make quiz</button>`;
}

function docCard(doc, quiz) {
  const title = escapeHtml(doc.title);
  return `
    <article class="doc-card glass lift" data-id="${escapeHtml(doc.id)}">
      <div class="doc-card__top">
        <span class="file-badge" aria-hidden="true">${icon('file', 20)}<span>PDF</span></span>
        <div class="doc-card__badges">
          ${quiz ? '<span class="badge badge--score">Quiz ready</span>' : ''}
          ${doc.source === 'local' ? '<span class="badge badge--local">Local file</span>' : ''}
        </div>
      </div>
      <div class="doc-card__body">
        <h3 class="doc-card__title">${title}</h3>
        <p class="doc-card__meta">${subjectChip(doc.subject)}<span>${doc.pages ? plural(doc.pages, 'page') : 'Pages not read'}</span><span>${formatBytes(doc.size)}</span><span>Updated ${timeAgo(doc.updatedAt)}</span></p>
        <ul class="tags">${doc.tags.map((t) => `<li><button type="button" class="tag" data-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button></li>`).join('')}</ul>
      </div>
      <div class="doc-card__actions">
        <div class="doc-card__buttons">
          <button type="button" class="btn btn--soft btn--sm" data-open aria-label="Open ${title}">${icon('eye', 16)}Open</button>
          ${quizButton(doc, quiz)}
        </div>
        <button type="button" class="btn btn--icon btn--ghost btn--danger-ghost" data-delete aria-label="Delete ${title}">${icon('trash', 18)}</button>
      </div>
    </article>`;
}

export default {
  id: 'library',
  title: 'Knowledge Library',
  skeleton: 'generic',

  mount(container) {
    const state = {
      docs: getDocuments(),
      status: 'loading', // 'loading' | 'ready' | 'error'
      error: '',
      query: ui.searchQuery,
      subject: 'all',
      tag: null,
      sort: 'recent',
      view: getSettings().libraryView,
    };
    let destroyed = false;

    container.innerHTML = `
      <header class="page-head">
        <div>
          <h1 class="page-title">Everything you've studied, in one place</h1>
          <p class="page-sub">Upload PDFs, sort them by subject and find them again in seconds.</p>
        </div>
      </header>

      <p class="notice notice--info" role="note">
        ${icon('info', 18)}
        <span><strong>${USE_DEMO ? 'Local demo.' : 'Backend mode.'}</strong>
        ${USE_DEMO ? 'Files you pick stay in this browser tab and the progress bar is simulated. Nothing is uploaded to a server until you connect the FastAPI backend.' : 'Files are uploaded to your FastAPI server.'}</span>
      </p>

      <section class="dropzone glass" id="dropzone" aria-labelledby="dropTitle">
        <input type="file" id="fileInput" accept=".pdf,application/pdf" multiple hidden />
        <span class="dropzone__icon">${icon('upload', 26)}</span>
        <h2 class="dropzone__title" id="dropTitle">Drag and drop PDFs here</h2>
        <p class="muted">PDF only, up to ${MAX_UPLOAD_MB} MB each.</p>
        <div class="dropzone__actions">
          <div class="field field--inline">
            <label for="uploadSubject">Add to</label>
            <select class="select" id="uploadSubject">${SUBJECTS.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('')}</select>
          </div>
          <button type="button" class="btn btn--primary" id="browseBtn">${icon('file', 18)}Browse files</button>
        </div>
        <ul class="upload-list" id="uploadList" aria-live="polite"></ul>
      </section>

      <section class="toolbar glass" aria-label="Filter documents">
        <div class="toolbar__row">
          <div class="search search--inline">
            <label class="sr-only" for="libSearch">Search the library</label>
            <span class="search__icon">${icon('search', 18)}</span>
            <input id="libSearch" type="search" placeholder="Search by title, subject or tag" autocomplete="off" value="${escapeHtml(state.query)}" />
          </div>
          <div class="field field--inline">
            <label for="libSort">Sort</label>
            <select class="select" id="libSort">
              <option value="recent">Recently updated</option>
              <option value="name">Name (A to Z)</option>
              <option value="pages">Most pages</option>
            </select>
          </div>
          <div class="segmented" role="group" aria-label="Layout">
            <button type="button" data-view="grid" aria-label="Grid view" aria-pressed="${state.view === 'grid'}">${icon('grid', 18)}</button>
            <button type="button" data-view="list" aria-label="List view" aria-pressed="${state.view === 'list'}">${icon('list', 18)}</button>
          </div>
        </div>
        <div class="chips" role="group" aria-label="Subjects" id="subjectChips"></div>
        <div class="chips" role="group" aria-label="Tags" id="tagChips"></div>
      </section>

      <p class="result-count" id="resultCount" aria-live="polite"></p>
      <section id="libResults" aria-label="Documents"></section>`;

    const dropzone = $('#dropzone', container);
    const fileInput = $('#fileInput', container);
    const searchInput = $('#libSearch', container);

    /* ------------------------------ Results ------------------------------ */
    function filtered() {
      const q = state.query.trim().toLowerCase();
      const list = state.docs.filter((doc) => {
        if (state.subject !== 'all' && doc.subject !== state.subject) return false;
        if (state.tag && !doc.tags.includes(state.tag)) return false;
        if (!q) return true;
        return [doc.title, subjectName(doc.subject), ...doc.tags].join(' ').toLowerCase().includes(q);
      });
      const sorters = {
        recent: (a, b) => b.updatedAt - a.updatedAt,
        name: (a, b) => a.title.localeCompare(b.title),
        pages: (a, b) => (b.pages ?? 0) - (a.pages ?? 0),
      };
      return list.sort(sorters[state.sort]);
    }

    function renderChips() {
      const counts = Object.fromEntries(SUBJECTS.map((s) => [s.id, state.docs.filter((d) => d.subject === s.id).length]));
      $('#subjectChips', container).innerHTML = [{ id: 'all', name: 'All subjects' }, ...SUBJECTS]
        .map((s) => {
          const count = s.id === 'all' ? state.docs.length : counts[s.id];
          return `<button type="button" class="filter-chip" data-subject="${s.id}" aria-pressed="${state.subject === s.id}">${escapeHtml(s.name)}<span class="filter-chip__count">${count}</span></button>`;
        })
        .join('');

      const tagCounts = {};
      state.docs.forEach((d) => d.tags.forEach((t) => (tagCounts[t] = (tagCounts[t] ?? 0) + 1)));
      const tags = Object.keys(tagCounts).sort((a, b) => tagCounts[b] - tagCounts[a] || a.localeCompare(b)).slice(0, 10);
      $('#tagChips', container).innerHTML = tags.length
        ? tags.map((t) => `<button type="button" class="filter-chip filter-chip--tag" data-tag="${escapeHtml(t)}" aria-pressed="${state.tag === t}">#${escapeHtml(t)}</button>`).join('')
        : '';
    }

    function renderResults() {
      const box = $('#libResults', container);
      const count = $('#resultCount', container);
      renderChips();

      if (state.status === 'loading') {
        count.textContent = '';
        box.innerHTML = skeletonCards(6);
        return;
      }
      if (state.status === 'error') {
        count.textContent = '';
        box.innerHTML = `
          <div class="empty glass" role="alert">
            <span class="empty__icon empty__icon--danger">${icon('alert', 28)}</span>
            <h2 class="empty__title">Could not load your documents</h2>
            <p class="muted">${escapeHtml(state.error)}</p>
            <button type="button" class="btn btn--primary" data-action="retry">${icon('retry', 18)}Try again</button>
          </div>`;
        return;
      }
      if (!state.docs.length) {
        count.textContent = '';
        box.innerHTML = `
          <div class="empty glass">
            <span class="empty__icon">${icon('library', 28)}</span>
            <h2 class="empty__title">Your library is empty</h2>
            <p class="muted">Add your first PDF (lecture notes, a lab manual, past papers) and it will show up here.</p>
            <button type="button" class="btn btn--primary" data-action="browse">${icon('upload', 18)}Browse files</button>
          </div>`;
        return;
      }

      const list = filtered();
      const hasFilters = state.subject !== 'all' || state.tag || state.query.trim();
      count.innerHTML = `Showing ${list.length} of ${plural(state.docs.length, 'document')}${hasFilters ? ' <button type="button" class="link-btn" data-action="clear">Clear filters</button>' : ''}`;

      if (!list.length) {
        box.innerHTML = `
          <div class="empty glass">
            <span class="empty__icon">${icon('search', 28)}</span>
            <h2 class="empty__title">No documents match</h2>
            <p class="muted">Try a different word, or remove a filter.</p>
            <button type="button" class="btn btn--soft" data-action="clear">Clear filters</button>
          </div>`;
        return;
      }
      const quizzes = getGeneratedQuizzes();
      box.innerHTML = `<div class="docs docs--${state.view}">${list.map((d) => docCard(d, quizzes[d.id])).join('')}</div>`;
    }

    /* ------------------------------ Uploads ------------------------------ */
    const progressHTML = (u) =>
      `<div class="progress" role="progressbar" aria-label="Progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${u.progress}"><span class="progress__bar"></span></div>`;

    const uploadText = (u) =>
      u.status === 'uploading'
        ? `${USE_DEMO ? 'Simulating upload' : 'Uploading'}... ${u.progress}%`
        : `Reading the PDF and writing quiz questions... ${u.progress}%`;

    function uploadStatusHTML(u) {
      if (u.status === 'error') return `<p class="upload__status">${escapeHtml(u.error)}</p>`;
      if (u.status === 'uploading' || u.status === 'analysing') return `${progressHTML(u)}<p class="upload__status">${uploadText(u)}</p>`;
      return u.quizId
        ? `<p class="upload__status">Added. Quiz ready with ${u.questionCount} questions. <button type="button" class="link-btn" data-action="take-quiz" data-quiz-id="${escapeHtml(u.quizId)}">Take quiz</button></p>`
        : `<p class="upload__status">Added to your library. No quiz this time: ${escapeHtml(u.note)}</p>`;
    }

    function renderUploads() {
      const list = $('#uploadList', container);
      if (!list) return;
      const finished = uploads.some((u) => u.status === 'done' || u.status === 'error');
      list.innerHTML =
        uploads
          .map(
            (u) => `
          <li class="upload upload--${u.status}" data-upload="${u.id}">
            <span class="upload__icon">${icon(u.status === 'error' ? 'alert' : u.status === 'done' && u.quizId ? 'checkCircle' : 'file', 18)}</span>
            <div class="upload__main">
              <p class="upload__name">${escapeHtml(u.name)}</p>
              ${uploadStatusHTML(u)}
            </div>
          </li>`,
          )
          .join('') + (finished ? '<li class="upload-clear"><button type="button" class="link-btn" data-action="clear-uploads">Clear list</button></li>' : '');
      uploads.forEach((u) => $(`[data-upload="${u.id}"] .progress`, list)?.style.setProperty('--value', `${u.progress}%`));
    }

    function updateUploadProgress(item) {
      const row = $(`[data-upload="${item.id}"]`, container);
      if (!row) return;
      $('.progress', row)?.style.setProperty('--value', `${item.progress}%`);
      const status = $('.upload__status', row);
      if (status && (item.status === 'uploading' || item.status === 'analysing')) status.textContent = uploadText(item);
    }

    // Add the file, then read it and write a quiz (shared with the Sources panel).
    async function processFile(file, subject) {
      const item = { id: uid('up'), name: file.name, status: 'uploading', progress: 0, error: '', note: '' };
      uploads.push(item);
      renderUploads();
      try {
        const { quiz, note } = await ingestFile(file, subject, {
          onStage: (stage, percent) => {
            const changedStage = item.status !== stage;
            item.status = stage;
            item.progress = percent;
            if (!changedStage) {
              updateUploadProgress(item);
              return;
            }
            renderUploads();
            if (stage === 'analysing') renderResults(); // shows "Analysing..." on the card
          },
        });
        if (quiz) {
          item.quizId = quiz.id;
          item.questionCount = quiz.questions.length;
          toast(`Quiz ready: ${quiz.questions.length} questions from ${file.name}`);
        } else {
          item.note = note;
          toast(`${file.name}: ${note}`, { type: 'info' });
        }
        item.status = 'done';
      } catch (err) {
        item.status = 'error';
        item.error = err.message;
        toast(`${file.name}: ${err.message}`, { type: 'error' });
      }
      renderUploads();
      if (!destroyed) renderResults();
    }

    async function handleFiles(fileList) {
      const subject = $('#uploadSubject', container)?.value ?? SUBJECTS[0].id;
      const files = [...fileList];
      fileInput.value = '';

      // Reject bad files straight away, so their errors do not wait for the others.
      const valid = files.filter((file) => {
        const problem = validateFile(file);
        if (!problem) return true;
        uploads.push({ id: uid('up'), name: file.name, status: 'error', error: problem, progress: 0 });
        toast(`${file.name}: ${problem}`, { type: 'error' });
        return false;
      });
      renderUploads();

      for (const file of valid) await processFile(file, subject); // one at a time keeps the tab responsive
    }

    // "Make quiz" / "Take quiz" button on a document card.
    async function onQuizClick(doc) {
      const existing = getGeneratedQuizzes()[doc.id];
      if (existing) {
        ui.startQuiz = existing.id;
        location.hash = '#/quizzes';
        return;
      }
      const file = getLocalFile(doc.id);
      if (USE_DEMO && !file) {
        toast(
          doc.source === 'demo'
            ? 'Sample documents have no PDF to read. Upload your own PDF to generate a quiz.'
            : 'Browsers do not keep local PDFs after a reload. Add this PDF again to generate a quiz.',
          { type: 'info' },
        );
        return;
      }
      const job = analyzeDocument(doc, file);
      renderResults();
      toast('Reading the PDF...', { type: 'info' });
      try {
        const quiz = await job;
        toast(`Quiz ready: ${quiz.questions.length} questions`);
      } catch (err) {
        toast(err.message, { type: 'error' });
      }
      if (!destroyed) renderResults();
    }

    /* ------------------------------- Loading ----------------------------- */
    async function load() {
      state.status = 'loading';
      renderResults();
      try {
        const docs = await api.listDocuments();
        if (destroyed) return;
        state.status = 'ready';
        setDocuments(docs); // emits data:changed -> refresh()
      } catch (err) {
        if (destroyed) return;
        state.status = 'error';
        state.error = err.message;
        renderResults();
      }
    }

    function refresh() {
      state.docs = getDocuments();
      if (state.status !== 'loading') renderResults();
    }

    /* ------------------------------- Events ------------------------------ */
    $('#browseBtn', container).addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => fileInput.files.length && handleFiles(fileInput.files));

    ['dragenter', 'dragover'].forEach((type) =>
      dropzone.addEventListener(type, (event) => {
        event.preventDefault();
        dropzone.classList.add('is-dragover');
      }),
    );
    ['dragleave', 'drop'].forEach((type) =>
      dropzone.addEventListener(type, (event) => {
        event.preventDefault();
        if (type === 'drop' || !dropzone.contains(event.relatedTarget)) dropzone.classList.remove('is-dragover');
      }),
    );
    dropzone.addEventListener('drop', (event) => event.dataTransfer?.files?.length && handleFiles(event.dataTransfer.files));

    // Stop the browser from opening a PDF if it is dropped outside the zone.
    const stopDefault = (event) => event.preventDefault();
    window.addEventListener('dragover', stopDefault);
    window.addEventListener('drop', stopDefault);

    searchInput.addEventListener('input', () => {
      state.query = searchInput.value;
      ui.searchQuery = state.query;
      emit('search', state.query);
      renderResults();
    });
    $('#libSort', container).addEventListener('change', (event) => {
      state.sort = event.target.value;
      renderResults();
    });

    function clearFilters() {
      state.subject = 'all';
      state.tag = null;
      state.query = '';
      ui.searchQuery = '';
      searchInput.value = '';
      emit('search', '');
      renderResults();
    }

    container.addEventListener('click', async (event) => {
      const target = event.target;

      const viewBtn = target.closest('[data-view]');
      if (viewBtn) {
        state.view = viewBtn.dataset.view;
        updateSettings({ libraryView: state.view });
        $$('[data-view]', container).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === state.view)));
        renderResults();
        return;
      }

      const subjectBtn = target.closest('[data-subject]');
      if (subjectBtn) {
        state.subject = subjectBtn.dataset.subject;
        renderResults();
        return;
      }

      const tagBtn = target.closest('[data-tag]');
      if (tagBtn) {
        state.tag = state.tag === tagBtn.dataset.tag ? null : tagBtn.dataset.tag;
        renderResults();
        return;
      }

      const actionBtn = target.closest('[data-action]');
      if (actionBtn) {
        const action = actionBtn.dataset.action;
        if (action === 'clear') clearFilters();
        if (action === 'browse') fileInput.click();
        if (action === 'retry') load();
        if (action === 'take-quiz') {
          ui.startQuiz = actionBtn.dataset.quizId;
          location.hash = '#/quizzes';
        }
        if (action === 'clear-uploads') {
          uploads = uploads.filter((u) => u.status === 'uploading');
          renderUploads();
        }
        return;
      }

      const card = target.closest('.doc-card');
      if (!card) return;
      const doc = state.docs.find((d) => d.id === card.dataset.id);
      if (!doc) return;

      if (target.closest('[data-open]')) openDocument(doc);
      if (target.closest('[data-quiz]')) await onQuizClick(doc);

      if (target.closest('[data-delete]')) {
        const ok = await confirmModal({
          title: 'Delete document?',
          message: `"${doc.title}" will be removed from your library. This cannot be undone.`,
          confirmLabel: 'Delete',
          danger: true,
        });
        if (!ok) return;
        try {
          await api.deleteDocument(doc.id);
          forgetLocalFile(doc.id);
          removeDocument(doc.id);
          toast('Document deleted');
        } catch (err) {
          toast(err.message, { type: 'error' });
        }
      }
    });

    function focusUpload() {
      dropzone.scrollIntoView({ behavior: 'smooth', block: 'center' });
      $('#browseBtn', container).focus({ preventScroll: true });
    }

    const offs = [
      on('data:changed', refresh),
      on('search', (query) => {
        if (state.query === query) return;
        state.query = query;
        searchInput.value = query;
        renderResults();
      }),
      on('focus:upload', focusUpload),
    ];

    renderUploads();
    renderResults();
    load();
    if (ui.focusUpload) {
      ui.focusUpload = false;
      setTimeout(focusUpload, 60);
    }

    return () => {
      destroyed = true;
      offs.forEach((off) => off());
      window.removeEventListener('dragover', stopDefault);
      window.removeEventListener('drop', stopDefault);
    };
  },
};
