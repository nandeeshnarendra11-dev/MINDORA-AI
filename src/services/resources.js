// Frontend service for Resource Getter (independent of Gemini AI and MINDORA LLM).
import { API_BASE } from './api.js';
import { getDocuments, getActiveNotebookId, addDocToNotebook } from '../data/store.js';
import { ingestFile, validateFile } from './uploader.js';
import { normalizeTags } from '../utils/format.js';

const RECENT_KEY = 'weiss-os:resourceSearches';
const MAX_RECENT = 8;

export const RESOURCE_SUGGESTIONS = [
  'BCS503',
  'Operating Systems',
  'Machine Learning',
  'Indian Constitution',
  'Data Structures and Algorithms',
  'Computer Networks Lecture Notes',
];

export function safeExternalUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

export function normalizeUrlKey(rawUrl) {
  const safe = safeExternalUrl(rawUrl);
  if (!safe) return '';
  try {
    const u = new URL(safe);
    u.hash = '';
    return `${u.hostname.replace(/^www\./i, '').toLowerCase()}${u.pathname.replace(/\/+$/, '')}${u.search}`;
  } catch {
    return '';
  }
}

export function getRecentSearches() {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((s) => typeof s === 'string' && s.trim()).slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

export function saveRecentSearch(query) {
  const clean = String(query || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (clean.length < 2) return getRecentSearches();
  const next = [clean, ...getRecentSearches().filter((item) => item.toLowerCase() !== clean.toLowerCase())].slice(0, MAX_RECENT);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    /* ignore storage errors */
  }
  return next;
}

export function clearRecentSearches() {
  try {
    localStorage.removeItem(RECENT_KEY);
  } catch {
    /* ignore */
  }
}

export function findExistingLibraryDoc(resource, docs = getDocuments()) {
  if (!resource) return null;
  const pdfKey = normalizeUrlKey(resource.pdfUrl || '');
  const landingKey = normalizeUrlKey(resource.landingUrl || '');
  const titleLow = String(resource.title || '')
    .toLowerCase()
    .replace(/\.pdf$/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

  for (const doc of docs) {
    const docUrlKey = normalizeUrlKey(doc.sourceUrl || '');
    const docLandingKey = normalizeUrlKey(doc.landingUrl || '');
    if (pdfKey && docUrlKey && pdfKey === docUrlKey) return doc;
    if (pdfKey && docLandingKey && pdfKey === docLandingKey) return doc;
    if (landingKey && docLandingKey && landingKey === docLandingKey && doc.source === 'web') return doc;
    if (titleLow && titleLow.length >= 12) {
      const dTitle = String(doc.title || '')
        .toLowerCase()
        .replace(/\.pdf$/i, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
      if (dTitle && dTitle === titleLow && doc.source === 'web') return doc;
    }
  }
  return null;
}

export function buildDownloadProxyUrl(pdfUrl, title, mode = 'attachment') {
  const safe = safeExternalUrl(pdfUrl);
  if (!safe) return '';
  const params = new URLSearchParams({
    url: safe,
    title: String(title || 'document.pdf').slice(0, 120),
    mode: mode === 'inline' ? 'inline' : 'attachment',
  });
  return `${API_BASE}/api/resources/download?${params.toString()}`;
}

async function parseErrorResponse(response, fallback) {
  try {
    const data = await response.json();
    if (typeof data?.detail === 'string' && data.detail) return data.detail;
  } catch {
    /* non-JSON body */
  }
  return fallback;
}

export async function fetchResourceConfig() {
  const response = await fetch(`${API_BASE}/api/resources/config`);
  if (!response.ok) throw new Error(await parseErrorResponse(response, 'Could not load Resource Getter configuration.'));
  return response.json();
}

export async function searchResources({ query, page = 1, pdfOnly = true, scope = 'all' }, { signal } = {}) {
  let response;
  try {
    response = await fetch(`${API_BASE}/api/resources/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, page, pdfOnly, scope }),
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new Error('Could not reach the MINDORA AI server to search online resources.');
  }
  if (!response.ok) {
    const err = new Error(await parseErrorResponse(response, `Search failed (HTTP ${response.status}).`));
    err.status = response.status;
    throw err;
  }
  return response.json();
}

export async function verifyResourcePdf({ url, landingUrl }) {
  const response = await fetch(`${API_BASE}/api/resources/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, landingUrl }),
  });
  if (!response.ok) {
    throw new Error(await parseErrorResponse(response, `Verification failed (HTTP ${response.status}).`));
  }
  return response.json();
}

function makePdfFilename(title) {
  const clean = String(title || 'document')
    .replace(/[\r\n\t<>:"/\\|?*\0]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  if (!clean) return 'resource.pdf';
  return /\.pdf$/i.test(clean) ? clean : `${clean}.pdf`;
}

export async function downloadResourcePdf(resource) {
  if (!resource?.pdfUrl || (resource.pdfStatus !== 'verified' && resource.pdfStatus !== 'landing_pdf_found')) {
    throw new Error('This resource does not have a verified downloadable PDF.');
  }
  const proxyUrl = buildDownloadProxyUrl(resource.pdfUrl, resource.title, 'attachment');
  const response = await fetch(proxyUrl);
  if (!response.ok) {
    throw new Error(await parseErrorResponse(response, 'Direct PDF download was not permitted by the source website.'));
  }
  const blob = await response.blob();
  const fileName = makePdfFilename(resource.title);
  const objectUrl = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
  }
  return { fileName, sizeBytes: blob.size };
}

/**
 * Downloads the verified PDF and feeds it into MINDORA AI's existing upload & RAG ingestion pipeline.
 */
export async function importResourceToLibrary(resource, { notebookId = null, onStage = () => {} } = {}) {
  const targetNbId = notebookId || getActiveNotebookId() || null;
  const existing = findExistingLibraryDoc(resource);
  if (existing) {
    if (targetNbId) addDocToNotebook(targetNbId, existing.id);
    return { doc: existing, duplicate: true, quiz: null, note: 'Already in your Knowledge Library.' };
  }

  if (!resource?.pdfUrl || (resource.pdfStatus !== 'verified' && resource.pdfStatus !== 'landing_pdf_found')) {
    throw new Error('Verify PDF availability before importing into your Library.');
  }

  onStage('downloading', 10);
  const proxyUrl = buildDownloadProxyUrl(resource.pdfUrl, resource.title, 'attachment');
  const response = await fetch(proxyUrl);
  if (!response.ok) {
    throw new Error(await parseErrorResponse(response, 'Could not fetch this PDF from the hosting website.'));
  }
  const blob = await response.blob();
  if (!blob.size) throw new Error('The downloaded PDF file was empty.');

  const fileName = makePdfFilename(resource.title);
  const pdfFile = new File([blob], fileName, { type: 'application/pdf' });
  const problem = validateFile(pdfFile);
  if (problem) throw new Error(problem);

  const tags = normalizeTags([
    ...(resource.priorityTier === 'gov_edu' ? ['academic'] : []),
    ...(resource.sourceProvider ? [resource.sourceProvider.toLowerCase().replace(/[^a-z0-9]+/g, '-')] : []),
    'web-resource',
  ]);

  const cleanTitle = String(resource.title || '').trim() || fileName.replace(/\.pdf$/i, '');
  const result = await ingestFile(pdfFile, {
    subject: null,
    title: cleanTitle,
    tags,
    notebookId: targetNbId,
    autoTopics: true,
    generateQuiz: false,
    sourceMeta: {
      source: 'web',
      sourceUrl: safeExternalUrl(resource.pdfUrl),
      landingUrl: safeExternalUrl(resource.landingUrl || resource.pdfUrl),
      websiteName: resource.websiteName || null,
      domain: resource.domain || null,
      author: resource.author || null,
      publisher: resource.publisher || null,
      publishedDate: resource.publishedDate || null,
      description: resource.description || null,
      sourceProvider: resource.sourceProvider || null,
    },
    onStage: (stage, pct) => onStage(stage, pct),
  });

  return { ...result, duplicate: false };
}
