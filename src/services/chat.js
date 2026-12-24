// ---------------------------------------------------------------------------
// Notebook-isolated chat engine shared by the Study Workspace and floating
// brain chat widget. Each notebook maintains its own separate chat history
// threads, stored persistently in browser storage.
// ---------------------------------------------------------------------------
import { emit } from '../utils/events.js';
import { api } from './api.js';
import {
  getActiveNotebookId,
  getActiveThread,
  getNotebookSelectedDocs,
  appendThreadMessage,
  replaceThreadMessages,
  createThread,
  setActiveThreadId,
  getThread,
  getGeneralChatMessages,
  appendGeneralChatMessage,
  replaceGeneralChatMessages,
} from '../data/store.js';
import { getText } from './text-index.js';
import { getLocalFile } from '../components/doc-viewer.js';
import { analyzePages } from './quiz-generator.js';

const pendingThreads = new Set();
const requestTokens = new Map();
let generalPending = false;
let generalToken = 0;

export const GENERAL_SUGGESTIONS = [
  'Explain how neural networks learn step by step',
  'Compare REST APIs and GraphQL with pros and cons',
  'Give me a 5-step study plan to master a new topic fast',
  'What is the difference between threads and processes?',
];

const changed = () => emit('chat:changed');
const generalChanged = () => emit('general-chat:changed');

export function getChat(notebookId = null) {
  const nbId = notebookId || getActiveNotebookId();
  if (!nbId) return { notebookId: null, thread: null, messages: [], pending: false };
  const thread = getActiveThread(nbId);
  return {
    notebookId: nbId,
    thread,
    messages: thread?.messages ?? [],
    pending: thread ? pendingThreads.has(thread.id) : false,
  };
}

export function isAnyChatPending() {
  return pendingThreads.size > 0 || generalPending;
}

export function getGeneralChat() {
  return {
    messages: getGeneralChatMessages(),
    pending: generalPending,
  };
}

export async function askGeneralQuestion(raw) {
  const text = raw.trim();
  if (!text || generalPending) return;

  const priorMessages = getGeneralChatMessages();
  appendGeneralChatMessage({ role: 'user', text });

  const token = ++generalToken;
  generalPending = true;
  generalChanged();

  try {
    const history = priorMessages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.text ?? (m.answer || []).join(' ') }));

    const reply = await api.askAssistant({
      question: text,
      history,
      subject: null,
      sources: [],
      mode: 'general',
    });
    if (generalToken !== token) return;
    appendGeneralChatMessage({
      role: 'assistant',
      kind: 'ai-general',
      heading: reply.heading || '',
      answer: reply.answer,
      bullets: reply.bullets,
      sources: [],
      diagram: reply.diagram || null,
      provider: reply.provider || 'gemini',
      model: reply.model || null,
    });
  } catch (err) {
    if (generalToken !== token) return;
    appendGeneralChatMessage({
      role: 'error',
      text: err.message || 'Something went wrong.',
      question: text,
    });
  } finally {
    if (generalToken === token) {
      generalPending = false;
      generalChanged();
    }
  }
}

export function retryGeneralQuestion(index) {
  const messages = getGeneralChatMessages();
  const failed = messages[index];
  if (!failed || failed.role !== 'error') return;
  const next = [...messages];
  next.splice(index, 1);
  const last = next[next.length - 1];
  if (last?.role === 'user' && last.text === failed.question) next.pop();
  replaceGeneralChatMessages(next);
  askGeneralQuestion(failed.question);
}

export function clearGeneralChat() {
  generalToken += 1;
  generalPending = false;
  replaceGeneralChatMessages([]);
}

async function indexedEntries(docs) {
  const entries = [];
  for (const doc of docs) {
    const pages = await getText(doc.id);
    if (pages) entries.push({ doc, pages });
  }
  return entries;
}

async function answer(notebookId, threadMessages, question) {
  const docs = getNotebookSelectedDocs(notebookId);
  const history = threadMessages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .slice(-8)
    .map((m) => ({ role: m.role, content: m.text ?? (m.answer || []).join(' ') }));

  if (!docs.length) {
    const reply = await api.askAssistant({
      question,
      history,
      subject: null,
      sources: [],
      mode: 'general',
    });
    return {
      kind: 'ai-general',
      heading: reply.heading || '',
      answer: reply.answer,
      bullets: reply.bullets,
      sources: [],
      diagram: reply.diagram || null,
      provider: reply.provider || 'gemini',
      model: reply.model || null,
    };
  }

  const sources = await Promise.all(
    docs.map(async (doc) => {
      const localFile = getLocalFile(doc.id);
      let pages = await getText(doc.id);
      if (localFile) {
        try {
          pages = await api.ensureDocumentText(doc, localFile);
        } catch {
          /* keep cached pages if OCR is unavailable for current provider */
        }
      }
      return {
        id: doc.id,
        title: doc.title,
        subject: doc.subject,
        tags: doc.tags,
        source: doc.source,
        pages: pages ?? undefined,
      };
    }),
  );

  const reply = await api.askAssistant({ question, history, subject: 'all', sources });
  return {
    kind: reply.hasPdfText ? 'ai' : 'ai-general',
    heading: reply.heading || '',
    answer: reply.answer,
    bullets: reply.bullets,
    sources: reply.sources,
    diagram: reply.diagram || null,
    provider: reply.provider || 'gemini',
    model: reply.model || null,
  };
}

export async function askQuestion(raw, notebookId = null) {
  const text = raw.trim();
  const nbId = notebookId || getActiveNotebookId();
  if (!text || !nbId) return;
  const thread = getActiveThread(nbId);
  if (!thread || pendingThreads.has(thread.id)) return;

  const priorMessages = [...thread.messages];
  appendThreadMessage(thread.id, { role: 'user', text });

  const token = (requestTokens.get(thread.id) ?? 0) + 1;
  requestTokens.set(thread.id, token);
  pendingThreads.add(thread.id);
  changed();

  try {
    const reply = await answer(nbId, priorMessages, text);
    if (requestTokens.get(thread.id) !== token) return;
    appendThreadMessage(thread.id, { role: 'assistant', ...reply });
  } catch (err) {
    if (requestTokens.get(thread.id) !== token) return;
    appendThreadMessage(thread.id, { role: 'error', text: err.message || 'Something went wrong.', question: text });
  } finally {
    if (requestTokens.get(thread.id) === token) {
      pendingThreads.delete(thread.id);
      changed();
    }
  }
}

export function retryQuestion(index, notebookId = null) {
  const { notebookId: nbId, thread } = getChat(notebookId);
  if (!nbId || !thread) return;
  const failed = thread.messages[index];
  if (!failed || failed.role !== 'error') return;
  const next = [...thread.messages];
  next.splice(index, 1);
  const last = next[next.length - 1];
  if (last?.role === 'user' && last.text === failed.question) next.pop();
  replaceThreadMessages(thread.id, next);
  askQuestion(failed.question, nbId);
}

export function clearChat(notebookId = null) {
  const { thread } = getChat(notebookId);
  if (!thread) return;
  requestTokens.set(thread.id, (requestTokens.get(thread.id) ?? 0) + 1);
  pendingThreads.delete(thread.id);
  replaceThreadMessages(thread.id, []);
}

export function startNewChat(notebookId = null) {
  const nbId = notebookId || getActiveNotebookId();
  if (!nbId) return null;
  return createThread(nbId, 'New conversation');
}

export function switchThread(notebookId, threadId) {
  const thread = getThread(threadId);
  if (!thread || thread.notebookId !== notebookId) return null;
  return setActiveThreadId(notebookId, threadId);
}

const suggestionCache = new Map();

export async function getSuggestions(notebookId = null) {
  const nbId = notebookId || getActiveNotebookId();
  const docs = nbId ? getNotebookSelectedDocs(nbId) : [];
  if (!docs.length) return GENERAL_SUGGESTIONS;
  const entries = await indexedEntries(docs);
  if (!entries.length) {
    const tags = [...new Set(docs.flatMap((d) => d.tags || []))].slice(0, 3);
    const list = docs.slice(0, 2).map((d) => `Summarize key ideas in ${d.title.replace(/\.pdf$/i, '')}`);
    tags.forEach((t) => list.push(`Explain ${t} with examples`));
    return list.slice(0, 4);
  }
  const key = `${nbId}:${entries.map((e) => `${e.doc.id}:${e.pages.length}`).join('|')}`;
  if (!suggestionCache.has(key)) {
    const terms = entries.flatMap((e) => analyzePages(e.pages).definitions.slice(0, 3).map((d) => d.term.toLowerCase()));
    const fresh = [...new Set(terms)].slice(0, 4).map((t) => `What is ${t}?`);
    suggestionCache.set(key, fresh.length ? fresh : ['What are the main ideas in these notes?']);
  }
  return suggestionCache.get(key);
}
