// ---------------------------------------------------------------------------
// API layer - connects the frontend to the server-side Gemini AI routes
// while keeping document/task/flashcard storage fast and local in the browser.
// ---------------------------------------------------------------------------
import { uid, wait } from '../utils/dom.js';
import { normalizeTags } from '../utils/format.js';
import { getDocuments, getAiProvider } from '../data/store.js';
import { getText, saveText } from './text-index.js';
import { wordsOf } from './quiz-generator.js';
import { normalizeChatDiagram } from '../utils/diagram.js';
import { getIdTokenHeader } from './firebase.js';

export const USE_DEMO = false;
export const API_BASE = '';

function isWeissActive() {
  return getAiProvider() === 'weiss';
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the PDF file.'));
    reader.readAsDataURL(file);
  });
}

async function request(path, options = {}) {
  let response;
  const authHeader = path === '/api/health' ? {} : await getIdTokenHeader();
  const mergedOptions = {
    ...options,
    headers: {
      ...authHeader,
      ...(options.headers || {}),
    },
  };
  try {
    response = await fetch(`${API_BASE}${path}`, mergedOptions);
  } catch {
    throw new Error('Cannot reach the MINDORA AI server.');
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

function normalizeDocument(raw) {
  const updated = typeof raw.updatedAt === 'string' ? Date.parse(raw.updatedAt) : raw.updatedAt;
  const sourceType = raw.source === 'web' || raw.source === 'demo' ? raw.source : 'local';
  return {
    id: String(raw.id),
    title: raw.title ?? raw.filename ?? 'Untitled.pdf',
    subject: raw.subject ?? null,
    pages: typeof raw.pages === 'number' ? raw.pages : null,
    size: typeof raw.size === 'number' ? raw.size : null,
    updatedAt: Number.isFinite(updated) ? updated : Date.now(),
    tags: normalizeTags(raw.tags),
    suggestedTags: normalizeTags(raw.suggestedTags),
    source: sourceType,
    ...(raw.sourceUrl ? { sourceUrl: String(raw.sourceUrl) } : {}),
    ...(raw.landingUrl ? { landingUrl: String(raw.landingUrl) } : {}),
    ...(raw.websiteName ? { websiteName: String(raw.websiteName) } : {}),
    ...(raw.domain ? { domain: String(raw.domain) } : {}),
    ...(raw.author ? { author: String(raw.author) } : {}),
    ...(raw.publisher ? { publisher: String(raw.publisher) } : {}),
    ...(raw.publishedDate ? { publishedDate: String(raw.publishedDate) } : {}),
    ...(raw.description ? { description: String(raw.description) } : {}),
    ...(raw.sourceProvider ? { sourceProvider: String(raw.sourceProvider) } : {}),
  };
}

async function storeLocalUpload(file, meta = {}, onProgress = () => {}) {
  const { subject = null, tags = [], title = null, sourceMeta = null } = meta;
  for (let p = 0; p < 100; p += 20) {
    onProgress(p);
    await wait(60);
  }
  onProgress(100);
  return normalizeDocument({
    id: uid('doc'),
    title: title || file.name,
    subject: subject || null,
    size: file.size,
    tags: normalizeTags(tags),
    ...(sourceMeta && typeof sourceMeta === 'object' ? sourceMeta : {}),
  });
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
  if (!questions.length) throw new Error('The AI service did not return any usable questions.');
  return questions;
}

export const api = {
  async health() {
    return request('/api/health');
  },

  async weissHealth() {
    return request('/api/weiss/health');
  },

  async weissProcessPdf(doc, file, { useOcrForScanned = true, handwritten = false } = {}) {
    const pdfBase64 = await fileToBase64(file);
    return request('/api/weiss/pdf/process', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        docId: doc.id,
        docTitle: doc.title,
        pdfBase64,
        useOcrForScanned,
        handwritten,
        indexKnowledge: true,
      }),
    });
  },

  async weissQueryKnowledge({ query, docIds = null, topK = 6 }) {
    return request('/api/weiss/knowledge/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, docIds, topK }),
    });
  },

  async weissOcrPage({ imageBase64, pageNumber = 1, mode = 'printed' }) {
    return request('/api/weiss/ocr/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64, pageNumber, mode }),
    });
  },

  async geminiExtractOcr({ docTitle, pages, handwritten = false }) {
    return request('/api/ocr/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ docTitle, pages, handwritten }),
    });
  },

  async extractPdfWithOcr(doc, file, { onProgress = () => {}, handwritten = false } = {}) {
    if (!file) throw new Error('The PDF file is not available. Add it again to extract text.');
    const weissMode = isWeissActive();
    const { extractPdfText, renderPdfPagesForOcr } = await import('./pdf-text.js');
    let { numPages, pages } = await extractPdfText(file, (f) => onProgress(f * 0.35));

    const lowTextPages = pages.filter((p) => String(p.text || '').replace(/\s+/g, '').length < 40).map((p) => p.page);
    const totalWords = pages.reduce((sum, p) => sum + wordsOf(p.text).length, 0);
    let ocrPages = 0;

    if (lowTextPages.length > 0 || totalWords < 80) {
      if (weissMode) {
        // Attempt full MINDORA PDF Engine + local OCR pipeline (never falls back to Gemini)
        let ocrResult = null;
        let processError = null;
        try {
          ocrResult = await api.weissProcessPdf(doc, file, { useOcrForScanned: true, handwritten });
          if (Array.isArray(ocrResult?.pages) && ocrResult.pages.length) {
            const ocrByPage = new Map(ocrResult.pages.map((p) => [Number(p.page), String(p.text || '')]));
            pages = pages.map((p) => {
              const existing = String(p.text || '').trim();
              const extracted = (ocrByPage.get(p.page) || '').trim();
              return { page: p.page, text: extracted.length > existing.length ? extracted : existing };
            });
            numPages = ocrResult.numPages || pages.length;
            ocrPages = Number(ocrResult.ocrPages) || 0;
          }
        } catch (err) {
          processError = err;
        }

        let weissWords = pages.reduce((sum, p) => sum + wordsOf(p.text).length, 0);

        // Fallback: render low-text pages in browser via pdf.js and run MINDORA /ocr/extract per page
        if (weissWords < 15) {
          const targets = (lowTextPages.length ? lowTextPages : pages.map((p) => p.page)).slice(0, 24);
          try {
            const rendered = await renderPdfPagesForOcr(file, targets, (f) => onProgress(0.35 + f * 0.25));
            const pageMap = new Map(pages.map((p) => [p.page, String(p.text || '')]));
            for (let i = 0; i < rendered.length; i += 1) {
              const pg = rendered[i];
              let pageText = '';
              try {
                const res = await api.weissOcrPage({
                  imageBase64: pg.imageBase64,
                  pageNumber: pg.page,
                  mode: handwritten ? 'handwritten' : 'printed',
                });
                pageText = String(res?.text || '').trim();
              } catch (err) {
                processError = processError || err;
              }
              if (pageText.length < 15) {
                try {
                  const fallbackRes = await api.weissOcrPage({
                    imageBase64: pg.imageBase64,
                    pageNumber: pg.page,
                    mode: handwritten ? 'printed' : 'handwritten',
                  });
                  const fallbackTxt = String(fallbackRes?.text || '').trim();
                  if (fallbackTxt.length > pageText.length) pageText = fallbackTxt;
                } catch {
                  /* optional secondary OCR fallback */
                }
              }
              const existing = String(pageMap.get(pg.page) || '').trim();
              if (pageText.length > existing.length) {
                pageMap.set(pg.page, pageText);
                ocrPages += 1;
              }
              onProgress(0.6 + ((i + 1) / Math.max(1, rendered.length)) * 0.35);
            }
            pages = pages.map((p) => ({ page: p.page, text: pageMap.get(p.page) || '' }));
            weissWords = pages.reduce((sum, p) => sum + wordsOf(p.text).length, 0);
            if (weissWords >= 15) {
              try {
                await request('/api/weiss/knowledge/index', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ docId: doc.id, docTitle: doc.title, subject: doc.subject, tags: doc.tags || [], pages }),
                });
              } catch {
                /* knowledge re-index will happen lazily on chat */
              }
            }
          } catch (renderErr) {
            processError = processError || renderErr;
          }
        }

        onProgress(1);
        if (weissWords < 15) {
          await saveText(doc.id, pages);
          const warningDetail =
            (Array.isArray(ocrResult?.warnings) && ocrResult.warnings[0]) ||
            processError?.message ||
            'No local OCR engine returned readable text.';
          throw new Error(`MINDORA OCR could not read this scanned/written PDF: ${warningDetail}`);
        }
      } else {
        // Gemini multimodal OCR on scanned / handwritten PDF pages
        const targets = (lowTextPages.length ? lowTextPages : pages.map((p) => p.page)).slice(0, 24);
        const rendered = await renderPdfPagesForOcr(file, targets, (f) => onProgress(0.35 + f * 0.25));
        const pageMap = new Map(pages.map((p) => [p.page, String(p.text || '')]));
        const batchSize = 4;
        const totalBatches = Math.max(1, Math.ceil(rendered.length / batchSize));

        for (let i = 0; i < rendered.length; i += batchSize) {
          const batch = rendered.slice(i, i + batchSize);
          const ocrRes = await api.geminiExtractOcr({
            docTitle: doc.title,
            pages: batch,
            handwritten: true,
          });
          for (const out of ocrRes.pages || []) {
            const pNum = Number(out.page);
            const ocrTxt = String(out.text || '').trim();
            const existing = String(pageMap.get(pNum) || '').trim();
            if (ocrTxt.length > existing.length) {
              pageMap.set(pNum, ocrTxt);
              ocrPages += 1;
            }
          }
          const batchIndex = Math.floor(i / batchSize) + 1;
          onProgress(0.6 + (batchIndex / totalBatches) * 0.4);
        }

        pages = pages.map((p) => ({ page: p.page, text: pageMap.get(p.page) || '' }));
      }
    } else {
      onProgress(1);
    }

    await saveText(doc.id, pages);
    return { numPages, pages, ocrPages };
  },

  async ensureDocumentText(doc, localFile = null) {
    const cached = await getText(doc.id);
    const cachedWords = Array.isArray(cached) ? cached.reduce((sum, p) => sum + wordsOf(p.text).length, 0) : 0;
    if (cachedWords >= 15) return cached;
    if (!localFile) return cached ?? null;
    const { pages } = await api.extractPdfWithOcr(doc, localFile);
    return pages;
  },

  async listDocuments() {
    await wait(120);
    return getDocuments();
  },

  async uploadDocument(file, { subject = null, tags = [], onProgress = () => {} } = {}) {
    return storeLocalUpload(file, { subject, tags }, onProgress);
  },

  async detectTopics({ docTitle, pages = [] }) {
    const endpoint = isWeissActive() ? '/api/weiss/ai/topics' : '/api/ai/topics';
    const data = await request(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ docTitle, pages }),
    });
    return normalizeTags(data.tags, 5);
  },

  async deleteDocument() {
    return { ok: true };
  },

  async generateQuiz(doc, { file, onProgress = () => {} } = {}) {
    if (!file) throw new Error('The PDF file is not available. Add it again to generate a quiz.');
    const weissMode = isWeissActive();
    const { numPages, pages } = await api.extractPdfWithOcr(doc, file, { onProgress });

    const totalWords = pages.reduce((sum, p) => sum + wordsOf(p.text).length, 0);
    if (totalWords < 15) {
      throw new Error(
        weissMode
          ? 'MINDORA OCR could not extract enough readable text from this scanned or written PDF.'
          : 'Could not detect readable text in this PDF even after OCR.',
      );
    }

    const endpoint = weissMode ? '/api/weiss/ai/quiz' : '/api/ai/quiz';
    const data = await request(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ docTitle: doc.title, subject: doc.subject, pages }),
    });
    return {
      questions: normalizeQuestions(data.questions),
      pages: numPages,
      keyTerms: Array.isArray(data.keyTerms) ? data.keyTerms : [],
      provider: weissMode ? 'weiss' : 'gemini',
      model: data.model || null,
    };
  },

  async generateQuizFromPages({ docTitle, subject, pages, format, language, length, difficulty, focus }) {
    const weissMode = isWeissActive();
    const endpoint = weissMode ? '/api/weiss/ai/quiz' : '/api/ai/quiz';
    const data = await request(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ docTitle, subject, pages, format, language, length, difficulty, focus }),
    });
    return {
      questions: normalizeQuestions(data.questions),
      keyTerms: Array.isArray(data.keyTerms) ? data.keyTerms : [],
      provider: weissMode ? 'weiss' : 'gemini',
      model: data.model || null,
    };
  },

  async generateStudio({ type, title, entries, format, language, length, difficulty, focus }) {
    const endpoint = isWeissActive() ? '/api/weiss/ai/studio' : '/api/ai/studio';
    return request(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, title, entries, format, language, length, difficulty, focus }),
    });
  },

  async generateSpeech({ text, voice = 'Kore', style, language = 'English' } = {}) {
    const weissMode = isWeissActive();
    const endpoint = weissMode ? '/api/weiss/ai/tts' : '/api/ai/tts';
    return request(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice, style, language }),
    });
  },

  async askAssistant({ question, history, subject, sources = [], mode = 'notebook' }) {
    const weissMode = isWeissActive();
    const isGeneral = mode === 'general';
    const endpoint = weissMode ? '/api/weiss/chat' : '/api/chat';
    const data = await request(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question,
        history,
        subject: isGeneral || subject === 'all' ? null : subject,
        sources: isGeneral ? [] : sources,
        mode: isGeneral ? 'general' : 'notebook',
      }),
    });
    return {
      heading: typeof data.heading === 'string' ? data.heading : '',
      answer: Array.isArray(data.answer) ? data.answer : [String(data.answer ?? '')],
      bullets: Array.isArray(data.bullets) ? data.bullets : [],
      sources: isGeneral ? [] : Array.isArray(data.sources) ? data.sources : [],
      diagram: normalizeChatDiagram(data.diagram),
      hasPdfText: isGeneral ? false : Boolean(data.hasPdfText),
      provider: weissMode ? 'weiss' : 'gemini',
      model: data.model || null,
    };
  },
};
