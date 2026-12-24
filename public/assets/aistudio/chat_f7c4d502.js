// ---------------------------------------------------------------------------
// Chat engine shared by the Studio page and the floating brain button.
//
// Demo mode, in order:
//   1. Keyword search over the text of the selected PDFs you uploaded
//      (real passages with page numbers, NOT AI-written).
//   2. Pre-written samples for the built-in sample documents (labelled demo).
// FastAPI mode: the question goes to POST /api/chat.
// ---------------------------------------------------------------------------
import { emit } from '../utils/events.js';
import { wait } from '../utils/dom.js';
import { api, USE_DEMO } from './api.js';
import { getSelectedDocs } from '../data/store.js';
import { getText, searchSources } from './text-index.js';
import { analyzePages } from './quiz-generator.js';
import { findSampleAnswer, SUGGESTED_QUESTIONS } from '../data/demo-data.js';

let messages = [];
let pending = false;
let requestId = 0;

export const getChat = () => ({ messages, pending });
const changed = () => emit('chat:changed');

async function indexedEntries(docs) {
  const entries = [];
  for (const doc of docs) {
    const pages = await getText(doc.id);
    if (pages) entries.push({ doc, pages });
  }
  return entries;
}

async function answer(question) {
  const docs = getSelectedDocs();
  if (!docs.length) {
    return { kind: 'none', answer: ['No sources are selected. Tick at least one source, or add a PDF.'], bullets: [], sources: [] };
  }

  if (!USE_DEMO) {
    const history = messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.text ?? m.answer.join(' ') }));
    return { kind: 'ai', ...(await api.askAssistant({ question, history, subject: 'all', sourceIds: docs.map((d) => d.id) })) };
  }

  const entries = await indexedEntries(docs);
  await wait(450 + Math.random() * 250); // short pause so the "thinking" animation is visible
  if (entries.length) {
    const hits = searchSources(question, entries);
    if (hits.length) {
      return {
        kind: 'extractive',
        answer: ['Here is what your selected PDFs say:'],
        bullets: hits.map((h) => h.sentence),
        sources: hits.map((h) => ({ doc: h.doc, page: h.page, snippet: '' })),
      };
    }
  }

  const sample = findSampleAnswer(question);
  if (docs.some((d) => d.source === 'demo') && sample.sources.length) return { kind: 'demo', ...sample };
  if (entries.length) {
    return {
      kind: 'none',
      answer: ['I could not find that in your selected PDFs. Try other keywords from your notes, or select more sources.'],
      bullets: [],
      sources: [],
    };
  }
  return { kind: 'demo', ...sample };
}

export async function askQuestion(raw) {
  const text = raw.trim();
  if (!text || pending) return;
  messages.push({ role: 'user', text });
  const mine = ++requestId;
  pending = true;
  changed();
  try {
    const reply = await answer(text);
    if (mine !== requestId) return; // conversation was cleared meanwhile
    messages.push({ role: 'assistant', ...reply });
  } catch (err) {
    if (mine !== requestId) return;
    messages.push({ role: 'error', text: err.message || 'Something went wrong.', question: text });
  }
  pending = false;
  changed();
}

export function retryQuestion(index) {
  const failed = messages[index];
  if (!failed || failed.role !== 'error') return;
  messages.splice(index, 1);
  const last = messages[messages.length - 1];
  if (last?.role === 'user' && last.text === failed.question) messages.pop();
  askQuestion(failed.question);
}

export function clearChat() {
  requestId += 1; // ignore any reply that is still on its way
  messages = [];
  pending = false;
  changed();
}

/* Suggested questions: taken from the definitions found in your selected PDFs. */
const suggestionCache = new Map();

export async function getSuggestions() {
  const docs = getSelectedDocs();
  const entries = await indexedEntries(docs);
  if (!entries.length) return SUGGESTED_QUESTIONS;
  const key = entries.map((e) => `${e.doc.id}:${e.pages.length}`).join('|');
  if (!suggestionCache.has(key)) {
    const terms = entries.flatMap((e) => analyzePages(e.pages).definitions.slice(0, 3).map((d) => d.term.toLowerCase()));
    const fresh = [...new Set(terms)].slice(0, 4).map((t) => `What is ${t}?`);
    suggestionCache.set(key, fresh.length ? fresh : ['What are the main ideas in these notes?']);
  }
  return suggestionCache.get(key);
}
