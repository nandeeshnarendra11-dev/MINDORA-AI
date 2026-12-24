// ---------------------------------------------------------------------------
// API layer - the ONLY file that talks to a backend.
//
// Demo mode (default): returns sample data, nothing leaves the browser.
// FastAPI mode:        set VITE_USE_DEMO=false in .env and these functions
//                      call the endpoints listed in README.md.
// ---------------------------------------------------------------------------
import { uid, wait } from '../utils/dom.js';
import { getDocuments } from '../data/store.js';
import { findSampleAnswer } from '../data/demo-data.js';
import { saveText } from './text-index.js';

export const USE_DEMO = import.meta.env.VITE_USE_DEMO !== 'false';
export const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

async function request(path, options) {
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, options);
  } catch {
    throw new Error('Cannot reach the server. Is the FastAPI backend running?');
  }
  if (!response.ok) {
    let detail = '';
    try {
      detail = (await response.json()).detail;
    } catch {
      /* body was not JSON */
    }
    throw new Error(typeof detail === 'string' && detail ? detail : `Request failed (${response.status})`);
  }
  return response.json();
}

// Make sure documents from the backend have the shape the UI expects.
function normalizeDocument(raw) {
  const updated = typeof raw.updatedAt === 'string' ? Date.parse(raw.updatedAt) : raw.updatedAt;
  return {
    id: String(raw.id),
    title: raw.title ?? raw.filename ?? 'Untitled.pdf',
    subject: raw.subject ?? 'dbms',
    pages: typeof raw.pages === 'number' ? raw.pages : null,
    size: typeof raw.size === 'number' ? raw.size : null,
    updatedAt: Number.isFinite(updated) ? updated : Date.now(),
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    source: USE_DEMO ? 'local' : 'server',
  };
}

function uploadWithProgress(file, subject, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const form = new FormData();
    form.append('file', file);
    form.append('subject', subject);
    xhr.open('POST', `${API_BASE}/api/documents`);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onerror = () => reject(new Error('Upload failed. Is the FastAPI backend running?'));
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(normalizeDocument(JSON.parse(xhr.responseText)));
        } catch {
          reject(new Error('The server sent an unexpected response.'));
        }
      } else {
        reject(new Error(`Upload failed (${xhr.status}).`));
      }
    };
    xhr.send(form);
  });
}

// Fake upload: progress ticks up locally. The file is NOT sent anywhere.
async function simulateUpload(file, subject, onProgress) {
  for (let p = 0; p < 100; p += 12 + Math.round(Math.random() * 8)) {
    onProgress(p);
    await wait(110);
  }
  onProgress(100);
  return normalizeDocument({ id: uid('doc'), title: file.name, subject, size: file.size, tags: ['uploaded'] });
}

function normalizeQuestions(list) {
  const questions = (Array.isArray(list) ? list : [])
    .map((q) => ({
      question: String(q.question ?? ''),
      options: Array.isArray(q.options) ? q.options.map(String) : [],
      answer: Number(q.answer),
      explain: String(q.explain ?? ''),
      page: q.page ?? null,
    }))
    .filter((q) => q.question && q.options.length >= 2 && Number.isInteger(q.answer) && q.options[q.answer] !== undefined);
  if (!questions.length) throw new Error('The server did not return any usable questions.');
  return questions;
}

export const api = {
  async health() {
    if (USE_DEMO) return { mode: 'demo' };
    return request('/api/health');
  },

  // GET /api/documents -> [{ id, title, subject, pages, size, updatedAt, tags }]
  async listDocuments() {
    if (USE_DEMO) {
      await wait(350);
      return getDocuments();
    }
    return (await request('/api/documents')).map(normalizeDocument);
  },

  // POST /api/documents (multipart: file, subject) -> document
  async uploadDocument(file, { subject, onProgress = () => {} }) {
    return USE_DEMO ? simulateUpload(file, subject, onProgress) : uploadWithProgress(file, subject, onProgress);
  },

  // DELETE /api/documents/{id}
  async deleteDocument(id) {
    if (USE_DEMO) {
      await wait(120);
      return { ok: true };
    }
    return request(`/api/documents/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  // Demo mode: reads the PDF in the browser (pdf.js) and builds questions with simple
  //            text rules. No AI model, and the file never leaves the device.
  // FastAPI mode: POST /api/documents/{id}/quiz -> { questions: [{ question, options, answer, explain, page }], pages?, keyTerms? }
  async generateQuiz(doc, { file, onProgress = () => {} } = {}) {
    if (USE_DEMO) {
      if (!file) throw new Error('The PDF file is not available. Add it again to generate a quiz.');
      const [{ extractPdfText }, { generateQuizFromPages }] = await Promise.all([import('./pdf-text.js'), import('./quiz-generator.js')]);
      const { numPages, pages } = await extractPdfText(file, onProgress);
      await saveText(doc.id, pages); // kept in this browser so chat and Studio can use it
      return { ...generateQuizFromPages(pages), pages: numPages };
    }
    const data = await request(`/api/documents/${encodeURIComponent(doc.id)}/quiz`, { method: 'POST' });
    return { questions: normalizeQuestions(data.questions), pages: data.pages ?? null, keyTerms: data.keyTerms ?? [] };
  },

  // POST /api/chat { question, history, subject, sourceIds } -> { answer, bullets?, sources: [{ doc, page, snippet }] }
  async askAssistant({ question, history, subject, sourceIds = [] }) {
    if (USE_DEMO) {
      await wait(900 + Math.random() * 600);
      return { ...findSampleAnswer(question), demo: true };
    }
    const data = await request('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, history, subject: subject === 'all' ? null : subject, sourceIds }),
    });
    return {
      answer: Array.isArray(data.answer) ? data.answer : [String(data.answer ?? '')],
      bullets: data.bullets ?? [],
      sources: data.sources ?? [],
      demo: false,
    };
  },
};
