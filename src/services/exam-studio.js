// Client API wrapper for AI Exam Studio.
// Reuses existing PDF text extraction, OCR, and engine status endpoints.
// Never silently falls back between Gemini AI and MINDORA AI (local Ollama + Qwen).

import { api } from './api.js';
import { getText, saveText } from './text-index.js';
import { getLocalFile } from '../components/doc-viewer.js';
import { getDocuments } from '../data/store.js';
import { getIdTokenHeader } from './firebase.js';

async function examRequest(path, options = {}) {
  let response;
  const authHeader = await getIdTokenHeader();
  const mergedOptions = {
    ...options,
    headers: {
      ...authHeader,
      ...(options.headers || {}),
    },
  };
  try {
    response = await fetch(path, mergedOptions);
  } catch {
    throw new Error('Cannot reach the MINDORA AI server. Check your connection and try again.');
  }

  let data = {};
  const text = await response.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { detail: text };
    }
  }

  if (!response.ok) {
    const err = new Error(
      typeof data.detail === 'string' && data.detail
        ? data.detail
        : `Request failed (${response.status}).`,
    );
    err.status = response.status;
    err.code = data.code || '';
    err.provider = data.provider || '';
    throw err;
  }

  return data;
}

export async function getEngineStatuses() {
  const [geminiRes, weissRes] = await Promise.allSettled([
    api.health(),
    api.weissHealth(),
  ]);

  const geminiReady = geminiRes.status === 'fulfilled' && Boolean(geminiRes.value?.aiReady);
  const weissData = weissRes.status === 'fulfilled' ? weissRes.value : null;
  const weissAvailable = Boolean(weissData?.running && weissData?.capabilities?.llm?.available);

  return {
    gemini: {
      id: 'gemini',
      name: 'Gemini AI',
      subtitle: 'Cloud API integration',
      available: geminiReady,
      statusLabel: geminiReady ? 'Ready' : 'API key missing',
      detail: geminiReady
        ? 'Uses your existing server-side Gemini API integration.'
        : 'GEMINI_API_KEY is not configured on the server.',
    },
    weiss: {
      id: 'weiss',
      name: 'MINDORA AI',
      subtitle: 'Local Ollama + Qwen integration',
      available: weissAvailable,
      statusLabel: weissAvailable ? 'Ready' : 'Offline',
      detail: weissAvailable
        ? `Connected to ${weissData?.model?.name || 'local Ollama + Qwen'} (${weissData?.endpointMode || 'local'}).`
        : weissData?.detail || 'Local Ollama + Qwen backend is not running. Start it to use this engine.',
    },
  };
}

export async function extractDocumentPages(doc, file = null, { onProgress = () => {} } = {}) {
  const targetDoc = doc || getDocuments().find((d) => d.id === file?.id);
  const resolvedFile = file || (targetDoc ? getLocalFile(targetDoc.id) : null);

  if (targetDoc?.id) {
    const cached = await getText(targetDoc.id);
    if (Array.isArray(cached) && cached.reduce((s, p) => s + String(p.text || '').trim().length, 0) >= 40) {
      onProgress(1);
      return { pages: cached, numPages: targetDoc.pages || cached.length, usedOcr: false };
    }
  }

  if (resolvedFile && targetDoc) {
    const { numPages, pages, usedOcr } = await api.extractPdfWithOcr(targetDoc, resolvedFile, { onProgress });
    await saveText(targetDoc.id, pages);
    return { pages, numPages, usedOcr: Boolean(usedOcr) };
  }

  throw new Error('This document has no extracted text saved yet. Please upload or re-select the PDF file to analyze it.');
}

export async function analyzeExamPdf({ provider, docTitle, subject = '', pages }) {
  return examRequest('/api/exam/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider, docTitle, subject, pages }),
  });
}

export async function generateExam({
  provider,
  title,
  docId,
  docTitle,
  pages,
  format,
  numQuestions,
  difficulty,
  selectedTopics,
  durationMinutes,
  marksPerQuestion,
  negativeMarking,
  negativeMarksPerWrong,
}) {
  return examRequest('/api/exam/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider,
      title,
      docId,
      docTitle,
      pages,
      format,
      numQuestions,
      difficulty,
      selectedTopics,
      durationMinutes,
      marksPerQuestion,
      negativeMarking,
      negativeMarksPerWrong,
    }),
  });
}

export async function evaluateExam({ examId, provider, answers, timeTakenSeconds }) {
  return examRequest('/api/exam/evaluate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      examId,
      provider,
      answers,
      timeTakenSeconds,
    }),
  });
}

export async function checkExamSession(examId) {
  return examRequest(`/api/exam/session/${encodeURIComponent(examId)}`, {
    method: 'GET',
  });
}

export async function discardExamSession(examId) {
  if (!examId) return { ok: true };
  try {
    return await examRequest('/api/exam/discard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ examId }),
    });
  } catch {
    return { ok: false };
  }
}

export function countWords(text) {
  const clean = String(text || '').trim();
  if (!clean) return 0;
  return clean.split(/\s+/).length;
}

export function formatDurationClock(totalSeconds) {
  const secs = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(secs / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  const rem = secs % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function formatExamEngineName(provider) {
  return provider === 'weiss' ? 'MINDORA AI (Ollama + Qwen)' : 'Gemini AI';
}
