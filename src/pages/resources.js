import { icon } from '../utils/icons.js';
import { escapeHtml, $ } from '../utils/dom.js';
import { formatBytes, plural } from '../utils/format.js';
import { getDocuments, getNotebooks, getActiveNotebookId, setActiveNotebookId } from '../data/store.js';
import { on } from '../utils/events.js';
import { toast } from '../components/toast.js';
import { openModal } from '../components/modal.js';
import { skeletonCards } from '../components/skeleton.js';
import {
  RESOURCE_SUGGESTIONS,
  fetchResourceConfig,
  searchResources,
  verifyResourcePdf,
  downloadResourcePdf,
  importResourceToLibrary,
  findExistingLibraryDoc,
  buildDownloadProxyUrl,
  getRecentSearches,
  saveRecentSearch,
  clearRecentSearches,
  safeExternalUrl,
} from '../services/resources.js';

function statusBadgeHtml(item) {
  if (item.pdfStatus === 'verified') {
    return `<span class="rg-status rg-status--verified">${icon('shieldCheck', 13)}Verified PDF</span>`;
  }
  if (item.pdfStatus === 'landing_pdf_found') {
    return `<span class="rg-status rg-status--verified">${icon('checkCircle', 13)}PDF found on page</span>`;
  }
  if (item.pdfStatus === 'blocked') {
    return `<span class="rg-status rg-status--blocked">${icon('lock', 13)}Direct access blocked</span>`;
  }
  if (item.pdfStatus === 'unavailable') {
    return `<span class="rg-status rg-status--unavailable">${icon('alert', 13)}PDF unavailable</span>`;
  }
  return `<span class="rg-status rg-status--unverified">${icon('info', 13)}Unverified link</span>`;
}

function tierBadgeHtml(item) {
  const cls = item?.sourceClassification;
  const label = item?.sourceClassificationLabel;
  if (cls === 'official_vtu') return `<span class="rg-tier rg-tier--official">${icon('shieldCheck', 12)}${escapeHtml(label || 'Official VTU')}</span>`;
  if (cls === 'official_gov_edu') return `<span class="rg-tier rg-tier--official">${icon('shieldCheck', 12)}${escapeHtml(label || 'Official Gov / Edu')}</span>`;
  if (cls === 'college_edu') return `<span class="rg-tier rg-tier--edu">${escapeHtml(label || 'College / University')}</span>`;
  if (cls === 'third_party_edu') return `<span class="rg-tier rg-tier--third">${escapeHtml(label || 'Third-party Educational')}</span>`;
  if (cls === 'repository') return `<span class="rg-tier rg-tier--repo">${escapeHtml(label || 'Open Repository')}</span>`;
  if (cls === 'third_party') return `<span class="rg-tier rg-tier--pub">${escapeHtml(label || 'Third-party Source')}</span>`;
  const tier = typeof item === 'string' ? item : item?.priorityTier;
  if (tier === 'gov_edu') return `<span class="rg-tier rg-tier--edu">Edu / Gov</span>`;
  if (tier === 'repository') return `<span class="rg-tier rg-tier--repo">Open Repository</span>`;
  if (tier === 'publisher') return `<span class="rg-tier rg-tier--pub">Academic Publisher</span>`;
  return '';
}

function truncateUrl(raw) {
  const safe = safeExternalUrl(raw);
  if (!safe) return '';
  try {
    const u = new URL(safe);
    const display = `${u.hostname.replace(/^www\./i, '')}${u.pathname}${u.search}`;
    return display.length > 78 ? `${display.slice(0, 75)}...` : display;
  } catch {
    return safe.slice(0, 78);
  }
}

export default {
  id: 'resources',
  title: 'Resource Getter',
  skeleton: 'generic',

  mount(container) {
    let destroyed = false;
    let activeAbort = null;

    const state = {
      query: '',
      scope: 'all',
      pdfOnly: true,
      page: 1,
      hasMore: false,
      totalFound: 0,
      results: [],
      status: 'idle', // 'idle' | 'loading' | 'loading_more' | 'ready' | 'error'
      error: '',
      errorStatus: 0,
      activeSources: [],
      warnings: [],
      searchMode: 'limited_open_access',
      limitedModeNotice: '',
      diagnostics: null,
      config: null,
      targetNotebookId: getActiveNotebookId() || '',
      recent: getRecentSearches(),
      verifyingIds: new Set(),
      downloadingIds: new Set(),
      importing: new Map(), // id -> { stage, percent }
      docs: getDocuments(),
    };

    container.innerHTML = `
      <header class="page-head">
        <div>
          <h1 class="page-title">Resource Getter</h1>
          <p class="page-sub">Search the live internet for educational PDFs, lecture notes, textbooks, government material, and open-access research papers. Works independently without Gemini or local AI models.</p>
        </div>
        <div class="rg-head-status" id="rgProviderStatus"></div>
      </header>

      <section class="rg-search-panel glass" aria-labelledby="rgSearchLabel">
        <form class="rg-search-form" id="rgSearchForm" role="search">
          <label class="sr-only" id="rgSearchLabel" for="rgSearchInput">Search online PDFs</label>
          <div class="search search--inline rg-search-input-wrap">
            <span class="search__icon">${icon('search', 18)}</span>
            <input
              id="rgSearchInput"
              type="search"
              maxlength="180"
              placeholder="Search any topic (e.g. Operating System Notes, Indian Constitution, Machine Learning)"
              autocomplete="off"
            />
          </div>
          <button type="submit" class="btn btn--primary rg-search-btn" id="rgSearchBtn">
            ${icon('globe', 18)}<span>Search Web</span>
          </button>
        </form>

        <div class="rg-controls">
          <div class="field field--inline">
            <label for="rgScope">Source focus</label>
            <select class="select select--sm" id="rgScope">
              <option value="all">All open sources</option>
              <option value="gov_edu">Universities &amp; Government</option>
              <option value="academic">Research papers &amp; notes</option>
              <option value="textbooks">Textbooks &amp; handbooks</option>
            </select>
          </div>
          <div class="field field--inline">
            <label for="rgNotebook">Import into notebook</label>
            <select class="select select--sm" id="rgNotebook"></select>
          </div>
          <label class="src-autotag rg-pdf-toggle" title="Prioritize directly accessible PDF files and open-access documents">
            <input type="checkbox" id="rgPdfOnly" checked />
            <span>PDF-focused search</span>
          </label>
        </div>

        <div class="rg-suggestions" id="rgSuggestions"></div>
      </section>

      <div id="rgConfigBanner"></div>
      <div id="rgMetaBar" class="rg-meta-bar" aria-live="polite"></div>
      <section id="rgResults" class="rg-results-wrap" aria-label="Online PDF search results"></section>
      <div id="rgPagination" class="rg-pagination"></div>`;

    const searchInput = $('#rgSearchInput', container);
    const searchBtn = $('#rgSearchBtn', container);
    const scopeSelect = $('#rgScope', container);
    const pdfOnlyCheck = $('#rgPdfOnly', container);
    const notebookSelect = $('#rgNotebook', container);

    function renderNotebookOptions() {
      const nbs = getNotebooks();
      const selected = state.targetNotebookId || getActiveNotebookId() || '';
      state.targetNotebookId = selected;
      notebookSelect.innerHTML =
        `<option value="">Active notebook</option>` +
        nbs
          .map((n) => `<option value="${escapeHtml(n.id)}" ${n.id === selected ? 'selected' : ''}>${escapeHtml(n.title)}</option>`)
          .join('');
    }

    function renderProviderStatus() {
      const box = $('#rgProviderStatus', container);
      const banner = $('#rgConfigBanner', container);
      const cfg = state.config;
      if (!cfg) {
        box.innerHTML = `<span class="rg-provider-chip">${icon('globe', 14)}Checking search sources...</span>`;
        banner.innerHTML = '';
        return;
      }

      if (cfg.webSearchConfigured && cfg.webSearchProvider) {
        const label =
          cfg.webSearchProvider === 'brave'
            ? 'Brave Web Search'
            : cfg.webSearchProvider === 'serper'
              ? 'Serper Web Search'
              : 'Tavily Web Search';
        box.innerHTML = `<span class="rg-provider-chip rg-provider-chip--live">${icon('checkCircle', 14)}${escapeHtml(label)} + Supplementary Repos</span>`;
        banner.innerHTML = '';
      } else {
        box.innerHTML = `<span class="rg-provider-chip rg-provider-chip--limited">${icon('alert', 14)}Limited-Source Mode</span>`;
        const noticeText =
          cfg.limitedModeNotice ||
          'Limited-source mode: no general-web search API key is configured. Results currently come only from OpenAlex, arXiv, Internet Archive, and DOAJ — not the full internet or official university sites like vtu.ac.in.';
        banner.innerHTML = `
          <div class="notice notice--info rg-config-note">
            ${icon('info', 18)}
            <span>${escapeHtml(noticeText)}</span>
          </div>`;
      }
    }

    function renderSuggestions() {
      const el = $('#rgSuggestions', container);
      const recentHtml = state.recent.length
        ? `<div class="rg-chip-row">
             <span class="rg-chip-label">Recent:</span>
             ${state.recent.map((q) => `<button type="button" class="filter-chip" data-pick-query="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join('')}
             <button type="button" class="link-btn rg-clear-recent" data-action="clear-recent">Clear</button>
           </div>`
        : '';
      const sugHtml = `<div class="rg-chip-row">
        <span class="rg-chip-label">Try:</span>
        ${RESOURCE_SUGGESTIONS.map((q) => `<button type="button" class="filter-chip filter-chip--tag" data-pick-query="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join('')}
      </div>`;
      el.innerHTML = recentHtml + sugHtml;
    }

    function renderMetaBar() {
      const bar = $('#rgMetaBar', container);
      if (state.status === 'idle') {
        bar.innerHTML = '';
        return;
      }
      if (state.status === 'loading') {
        bar.innerHTML = `<p class="rg-progress-line">${icon('retry', 15, 'spin')}<span>Searching external websites and verifying top PDFs for &ldquo;${escapeHtml(state.query)}&rdquo;...</span></p>`;
        return;
      }
      if (state.status === 'error') {
        bar.innerHTML = '';
        return;
      }
      const sourceText = state.activeSources.length ? ` via ${state.activeSources.map(escapeHtml).join(', ')}` : '';
      const modeText = state.searchMode === 'limited_open_access' ? ' · Limited-source mode' : ' · General-web search';
      const warnText = state.warnings.length
        ? `<span class="rg-warn-inline" title="${escapeHtml(state.warnings.join(' | '))}">${icon('alert', 14)}${plural(state.warnings.length, 'source')} temporarily unavailable</span>`
        : '';
      const diag = state.diagnostics;
      let diagHtml = '';
      if (diag) {
        const providerLines = (diag.providerStats || [])
          .map((p) => `<li><strong>${escapeHtml(p.provider)}</strong> (${escapeHtml(p.kind)}): ${p.rawCount} fetched, ${p.keptCount} kept${p.error ? ` — <em>${escapeHtml(p.error)}</em>` : ''}</li>`)
          .join('');
        const queryList = (diag.executedQueries || [])
          .map((q) => `<li><code>${escapeHtml(q.provider)}</code>: ${escapeHtml(q.query)}</li>`)
          .join('');
        const filteredLines = (diag.filteredOut || [])
          .map((f) => `<li>${f.count} filtered — ${escapeHtml(f.reason)}</li>`)
          .join('');
        diagHtml = `
          <details class="rg-diagnostics">
            <summary>Search diagnostics (${diag.rawTotal} scanned · ${diag.duplicatesRemoved} duplicates removed · ${plural((diag.executedQueries || []).length, 'query')})</summary>
            <div class="rg-diagnostics__body">
              <p><strong>Mode:</strong> ${diag.searchMode === 'general_web' ? 'General web + supplementary' : 'Limited-source (open-access repositories only)'} · <strong>Intent:</strong> ${escapeHtml(diag.queryIntent)}${diag.subjectCodes?.length ? ` · <strong>Subject code:</strong> ${escapeHtml(diag.subjectCodes.join(', '))}` : ''}</p>
              ${providerLines ? `<div><strong>Providers</strong><ul>${providerLines}</ul></div>` : ''}
              ${queryList ? `<div><strong>Executed queries</strong><ul>${queryList}</ul></div>` : ''}
              ${filteredLines ? `<div><strong>Filtered out</strong><ul>${filteredLines}</ul></div>` : ''}
            </div>
          </details>`;
      }
      bar.innerHTML = `
        <p class="result-count">Found <strong>${plural(state.results.length, 'relevant result')}</strong>${state.totalFound > state.results.length ? ` (${state.totalFound} total kept)` : ''}${sourceText}${modeText}</p>
        ${warnText}
        ${diagHtml}`;
    }

    function renderResultCard(item) {
      const existingDoc = findExistingLibraryDoc(item, state.docs);
      const isVerified = (item.pdfStatus === 'verified' || item.pdfStatus === 'landing_pdf_found') && Boolean(item.pdfUrl);
      const isVerifying = state.verifyingIds.has(item.id);
      const isDownloading = state.downloadingIds.has(item.id);
      const imp = state.importing.get(item.id);
      const landingSafe = safeExternalUrl(item.landingUrl || item.url);
      const pdfSafe = safeExternalUrl(item.pdfUrl || '');
      const favSafe = safeExternalUrl(item.faviconUrl || '');
      const metaParts = [
        item.author ? `<span><strong>Author:</strong> ${escapeHtml(item.author)}</span>` : '',
        item.publisher ? `<span><strong>Publisher:</strong> ${escapeHtml(item.publisher)}</span>` : '',
        item.publishedDate ? `<span>${escapeHtml(item.publishedDate)}</span>` : '',
        `<span>Format: <strong>${escapeHtml(item.format || 'Web Page')}</strong></span>`,
        item.sizeBytes ? `<span>${formatBytes(item.sizeBytes)}</span>` : '',
      ].filter(Boolean);

      const openPdfBtn = isVerified && pdfSafe
        ? `<button type="button" class="btn btn--soft btn--sm" data-rg-open="${escapeHtml(item.id)}">${icon('eye', 15)}Open PDF</button>`
        : `<button type="button" class="btn btn--soft btn--sm" data-rg-verify="${escapeHtml(item.id)}" ${isVerifying || item.pdfStatus === 'blocked' || item.pdfStatus === 'unavailable' ? 'disabled' : ''}>${icon(isVerifying ? 'retry' : 'shieldCheck', 15, isVerifying ? 'spin' : '')}${isVerifying ? 'Checking...' : item.pdfStatus === 'blocked' || item.pdfStatus === 'unavailable' ? 'PDF Unconfirmed' : 'Verify PDF'}</button>`;

      const downloadBtn = isVerified && pdfSafe
        ? `<button type="button" class="btn btn--soft btn--sm" data-rg-download="${escapeHtml(item.id)}" ${isDownloading ? 'disabled' : ''}>${icon(isDownloading ? 'retry' : 'download', 15, isDownloading ? 'spin' : '')}${isDownloading ? 'Downloading...' : 'Download PDF'}</button>`
        : '';

      let libraryBtn = '';
      if (existingDoc) {
        libraryBtn = `<button type="button" class="btn btn--soft btn--sm rg-btn-imported" data-rg-ask="${escapeHtml(existingDoc.id)}">${icon('checkCircle', 15)}In Library · Ask AI</button>`;
      } else if (imp) {
        const label = imp.stage === 'downloading' ? 'Fetching PDF...' : imp.stage === 'uploading' ? `Saving ${imp.percent}%` : `Indexing ${imp.percent}%`;
        libraryBtn = `<button type="button" class="btn btn--primary btn--sm" disabled>${icon('retry', 15, 'spin')}${label}</button>`;
      } else if (isVerified && pdfSafe) {
        libraryBtn = `<button type="button" class="btn btn--primary btn--sm" data-rg-import="${escapeHtml(item.id)}">${icon('plus', 15)}Add to Library</button>`;
      } else {
        libraryBtn = `<button type="button" class="btn btn--ghost btn--sm" disabled title="Verify a downloadable PDF before adding to Library">${icon('plus', 15)}Add to Library</button>`;
      }

      const displaySourceUrl = pdfSafe || landingSafe;

      return `
        <article class="rg-card glass lift" data-rg-id="${escapeHtml(item.id)}">
          <div class="rg-card__head">
            <div class="rg-card__site">
              <span class="rg-favicon-wrap" aria-hidden="true">
                ${favSafe ? `<img class="rg-favicon" src="${escapeHtml(favSafe)}" alt="" loading="lazy" referrerpolicy="no-referrer" />` : ''}
                <span class="rg-favicon-fallback"${favSafe ? ' hidden' : ''}>${icon('globe', 15)}</span>
              </span>
              <span class="rg-site-name">${escapeHtml(item.websiteName || item.domain)}</span>
              <span class="rg-site-domain">${escapeHtml(item.domain)}</span>
              ${tierBadgeHtml(item)}
            </div>
            <div class="rg-card__badges">
              ${statusBadgeHtml(item)}
              <span class="rg-provider-tag">${escapeHtml(item.sourceProvider)}</span>
            </div>
          </div>

          <div class="rg-card__body">
            <h2 class="rg-card__title">${escapeHtml(item.title)}</h2>
            <p class="rg-card__desc">${escapeHtml(item.description)}</p>
            <div class="rg-card__meta">${metaParts.join('<span class="rg-dot">·</span>')}</div>
            ${displaySourceUrl ? `<p class="rg-card__url">${icon('file', 13)}<span title="${escapeHtml(displaySourceUrl)}">${escapeHtml(truncateUrl(displaySourceUrl))}</span></p>` : ''}
            ${item.statusDetail ? `<p class="rg-card__note">${icon('info', 14)}<span>${escapeHtml(item.statusDetail)}</span></p>` : ''}
          </div>

          <div class="rg-card__actions">
            ${openPdfBtn}
            ${downloadBtn}
            ${landingSafe ? `<a class="btn btn--ghost btn--sm" href="${escapeHtml(landingSafe)}" target="_blank" rel="noopener noreferrer">${icon('external', 15)}Visit Website</a>` : ''}
            ${libraryBtn}
          </div>
        </article>`;
    }

    function bindFaviconFallbacks(root) {
      root.querySelectorAll('img.rg-favicon').forEach((img) => {
        img.addEventListener(
          'error',
          () => {
            img.hidden = true;
            const fb = img.nextElementSibling;
            if (fb) fb.hidden = false;
          },
          { once: true },
        );
      });
    }

    function renderResults() {
      const box = $('#rgResults', container);
      const pag = $('#rgPagination', container);
      renderMetaBar();

      if (state.status === 'idle') {
        box.innerHTML = `
          <div class="empty glass rg-empty">
            <span class="empty__icon">${icon('globe', 30)}</span>
            <h2 class="empty__title">Discover real study PDFs across the web</h2>
            <p class="muted">Enter any subject, lecture topic, textbook name, or research keyword above. Resource Getter verifies PDF availability and lets you open, download, or import directly into your Knowledge Library and RAG chat.</p>
          </div>`;
        pag.innerHTML = '';
        return;
      }

      if (state.status === 'loading') {
        box.innerHTML = skeletonCards(4);
        pag.innerHTML = '';
        return;
      }

      if (state.status === 'error') {
        const isRateLimit = state.errorStatus === 429;
        box.innerHTML = `
          <div class="empty glass" role="alert">
            <span class="empty__icon empty__icon--danger">${icon(isRateLimit ? 'clock' : 'alert', 28)}</span>
            <h2 class="empty__title">${isRateLimit ? 'Search rate limit reached' : 'Could not complete online search'}</h2>
            <p class="muted">${escapeHtml(state.error)}</p>
            <button type="button" class="btn btn--primary" data-action="retry-search">${icon('retry', 17)}Try again</button>
          </div>`;
        pag.innerHTML = '';
        return;
      }

      if (!state.results.length) {
        const limitedHint =
          state.searchMode === 'limited_open_access'
            ? 'Resource Getter is in limited-source mode (no general-web search API key configured), so university websites like vtu.ac.in, syllabus pages, and notes portals cannot be searched yet. Configure BRAVE_SEARCH_API_KEY, SERPER_API_KEY, or TAVILY_API_KEY in your server .env file for complete web results.'
            : 'Try broader keywords, switch Source focus to "All open sources", or uncheck PDF-focused search.';
        box.innerHTML = `
          <div class="empty glass">
            <span class="empty__icon">${icon('search', 28)}</span>
            <h2 class="empty__title">No relevant PDFs or pages found</h2>
            <p class="muted">${escapeHtml(limitedHint)}</p>
            <button type="button" class="btn btn--soft" data-action="broaden-search">Search all open sources</button>
          </div>`;
        pag.innerHTML = '';
        return;
      }

      box.innerHTML = `<div class="rg-list">${state.results.map(renderResultCard).join('')}</div>`;
      bindFaviconFallbacks(box);

      if (state.hasMore) {
        pag.innerHTML = `
          <button type="button" class="btn btn--soft" id="rgLoadMoreBtn" ${state.status === 'loading_more' ? 'disabled' : ''}>
            ${icon(state.status === 'loading_more' ? 'retry' : 'plus', 16, state.status === 'loading_more' ? 'spin' : '')}
            <span>${state.status === 'loading_more' ? 'Loading more results...' : 'Load more results'}</span>
          </button>`;
      } else {
        pag.innerHTML = '';
      }
    }

    async function runSearch(rawQuery, { page = 1, append = false } = {}) {
      const q = String(rawQuery || '').replace(/\s+/g, ' ').trim();
      if (q.length < 2) {
        toast('Enter at least 2 characters to search.', { type: 'info' });
        searchInput.focus();
        return;
      }

      if (activeAbort) activeAbort.abort();
      activeAbort = new AbortController();

      state.query = q;
      searchInput.value = q;
      state.page = page;
      state.error = '';
      state.errorStatus = 0;
      state.status = append ? 'loading_more' : 'loading';
      if (!append) state.results = [];
      searchBtn.disabled = true;
      renderResults();

      try {
        const data = await searchResources(
          { query: q, page, pdfOnly: state.pdfOnly, scope: state.scope },
          { signal: activeAbort.signal },
        );
        if (destroyed) return;
        state.recent = saveRecentSearch(q);
        renderSuggestions();
        state.activeSources = Array.isArray(data.activeSources) ? data.activeSources : [];
        state.warnings = Array.isArray(data.providerWarnings) ? data.providerWarnings : [];
        state.searchMode = data.searchMode || (data.webSearchConfigured ? 'general_web' : 'limited_open_access');
        state.limitedModeNotice = data.limitedModeNotice || '';
        state.diagnostics = data.diagnostics || null;
        state.hasMore = Boolean(data.hasMore);
        if (append) {
          const existingIds = new Set(state.results.map((r) => r.id));
          const fresh = (Array.isArray(data.results) ? data.results : []).filter((r) => !existingIds.has(r.id));
          state.results = [...state.results, ...fresh];
          state.totalFound = Math.max(state.totalFound, state.results.length);
        } else {
          state.results = Array.isArray(data.results) ? data.results : [];
          state.totalFound = Number(data.totalFound) || state.results.length;
        }
        state.status = 'ready';
      } catch (err) {
        if (destroyed || err?.name === 'AbortError') return;
        state.error = err?.message || 'Unexpected search error.';
        state.errorStatus = Number(err?.status) || 0;
        if (!append) state.status = 'error';
        else {
          state.status = 'ready';
          toast(state.error, { type: 'error' });
        }
      } finally {
        if (!destroyed) {
          searchBtn.disabled = false;
          renderResults();
        }
      }
    }

    async function handleVerify(id) {
      const item = state.results.find((r) => r.id === id);
      if (!item || state.verifyingIds.has(id)) return;
      state.verifyingIds.add(id);
      renderResults();
      try {
        const queryHints = state.query
          .split(/[^a-zA-Z0-9]+/)
          .filter((t) => t.length >= 2)
          .slice(0, 6);
        const out = await verifyResourcePdf({ url: item.pdfUrl || item.landingUrl, landingUrl: item.landingUrl, queryHints });
        if (destroyed) return;
        item.pdfUrl = out.pdfUrl;
        item.pdfStatus = out.pdfStatus;
        item.pdfStatusLabel = out.pdfStatusLabel;
        item.sizeBytes = out.sizeBytes ?? item.sizeBytes;
        item.statusDetail = out.statusDetail;
        if (out.pdfUrl) {
          item.format = 'PDF';
          toast('PDF verified and ready to open, download, or import.');
        } else {
          toast(out.statusDetail || 'No direct downloadable PDF could be confirmed.', { type: 'info' });
        }
      } catch (err) {
        if (!destroyed) toast(err.message || 'Verification failed.', { type: 'error' });
      } finally {
        state.verifyingIds.delete(id);
        if (!destroyed) renderResults();
      }
    }

    function handleOpenPdf(item) {
      const pdfSafe = safeExternalUrl(item.pdfUrl || '');
      if (!pdfSafe) return;
      const inlineProxy = buildDownloadProxyUrl(pdfSafe, item.title, 'inline');
      openModal({
        title: item.title,
        size: 'lg',
        body: `
          <div class="rg-preview-meta">
            <span><strong>Source:</strong> ${escapeHtml(item.websiteName || item.domain)}</span>
            ${item.sizeBytes ? `<span>${formatBytes(item.sizeBytes)}</span>` : ''}
            <a class="link-btn" href="${escapeHtml(pdfSafe)}" target="_blank" rel="noopener noreferrer">Open original PDF URL</a>
          </div>
          <iframe src="${escapeHtml(inlineProxy)}" title="${escapeHtml(item.title)}" class="rg-preview-frame"></iframe>`,
        footer: `
          <a class="btn btn--ghost" href="${escapeHtml(safeExternalUrl(item.landingUrl) || pdfSafe)}" target="_blank" rel="noopener noreferrer">${icon('external', 16)}Visit Website</a>
          <button type="button" class="btn btn--soft" id="rgModalDownload">${icon('download', 16)}Download PDF</button>
          <button type="button" class="btn btn--primary" data-close>Close</button>`,
        onMount: (el) => {
          $('#rgModalDownload', el)?.addEventListener('click', () => handleDownload(item.id));
        },
      });
    }

    async function handleDownload(id) {
      const item = state.results.find((r) => r.id === id);
      if (!item || state.downloadingIds.has(id)) return;
      state.downloadingIds.add(id);
      renderResults();
      try {
        const res = await downloadResourcePdf(item);
        toast(`Downloaded ${res.fileName}`);
      } catch (err) {
        item.statusDetail = err.message || 'Download blocked by source website.';
        toast(item.statusDetail, { type: 'error' });
      } finally {
        state.downloadingIds.delete(id);
        if (!destroyed) renderResults();
      }
    }

    async function handleImport(id) {
      const item = state.results.find((r) => r.id === id);
      if (!item || state.importing.has(id)) return;
      state.importing.set(id, { stage: 'downloading', percent: 5 });
      renderResults();
      try {
        const res = await importResourceToLibrary(item, {
          notebookId: state.targetNotebookId || null,
          onStage: (stage, percent) => {
            if (destroyed) return;
            state.importing.set(id, { stage, percent });
            renderResults();
          },
        });
        if (destroyed) return;
        state.docs = getDocuments();
        if (res.duplicate) {
          toast('This document is already in your Knowledge Library.', { type: 'info' });
        } else {
          toast(res.note ? `"${item.title}" added — ${res.note}` : `"${item.title}" added to Knowledge Library and indexed for RAG chat.`);
        }
      } catch (err) {
        if (!destroyed) {
          toast(err.message || 'Could not import PDF into your Library.', { type: 'error' });
        }
      } finally {
        state.importing.delete(id);
        if (!destroyed) renderResults();
      }
    }

    $('#rgSearchForm', container).addEventListener('submit', (e) => {
      e.preventDefault();
      runSearch(searchInput.value, { page: 1, append: false });
    });

    scopeSelect.addEventListener('change', () => {
      state.scope = scopeSelect.value;
      if (state.query && state.status === 'ready') runSearch(state.query, { page: 1, append: false });
    });

    pdfOnlyCheck.addEventListener('change', () => {
      state.pdfOnly = pdfOnlyCheck.checked;
      if (state.query && state.status === 'ready') runSearch(state.query, { page: 1, append: false });
    });

    notebookSelect.addEventListener('change', () => {
      state.targetNotebookId = notebookSelect.value;
    });

    container.addEventListener('click', (e) => {
      const pick = e.target.closest('[data-pick-query]');
      if (pick) {
        runSearch(pick.dataset.pickQuery, { page: 1, append: false });
        return;
      }

      const actionBtn = e.target.closest('[data-action]');
      if (actionBtn) {
        const act = actionBtn.dataset.action;
        if (act === 'clear-recent') {
          clearRecentSearches();
          state.recent = [];
          renderSuggestions();
        } else if (act === 'retry-search') {
          runSearch(state.query, { page: 1, append: false });
        } else if (act === 'broaden-search') {
          state.scope = 'all';
          state.pdfOnly = false;
          scopeSelect.value = 'all';
          pdfOnlyCheck.checked = false;
          runSearch(state.query, { page: 1, append: false });
        }
        return;
      }

      if (e.target.closest('#rgLoadMoreBtn')) {
        runSearch(state.query, { page: state.page + 1, append: true });
        return;
      }

      const verifyBtn = e.target.closest('[data-rg-verify]');
      if (verifyBtn) {
        handleVerify(verifyBtn.dataset.rgVerify);
        return;
      }

      const openBtn = e.target.closest('[data-rg-open]');
      if (openBtn) {
        const item = state.results.find((r) => r.id === openBtn.dataset.rgOpen);
        if (item) handleOpenPdf(item);
        return;
      }

      const dlBtn = e.target.closest('[data-rg-download]');
      if (dlBtn) {
        handleDownload(dlBtn.dataset.rgDownload);
        return;
      }

      const impBtn = e.target.closest('[data-rg-import]');
      if (impBtn) {
        handleImport(impBtn.dataset.rgImport);
        return;
      }

      const askBtn = e.target.closest('[data-rg-ask]');
      if (askBtn) {
        const docId = askBtn.dataset.rgAsk;
        const nb = getNotebooks().find((n) => (n.docIds || []).includes(docId));
        if (nb) setActiveNotebookId(nb.id, { touch: true });
        location.hash = '#/assistant';
      }
    });

    const offData = on('data:changed', () => {
      state.docs = getDocuments();
      renderNotebookOptions();
      if (state.status === 'ready') renderResults();
    });

    renderNotebookOptions();
    renderProviderStatus();
    renderSuggestions();
    renderResults();

    fetchResourceConfig()
      .then((cfg) => {
        if (destroyed) return;
        state.config = cfg;
        renderProviderStatus();
      })
      .catch(() => {
        if (destroyed) return;
        state.config = { webSearchConfigured: false, webSearchProvider: null };
        renderProviderStatus();
      });

    return () => {
      destroyed = true;
      activeAbort?.abort();
      offData();
    };
  },
};
