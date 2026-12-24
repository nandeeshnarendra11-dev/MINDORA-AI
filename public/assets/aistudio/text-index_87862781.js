// ---------------------------------------------------------------------------
// Keeps the text of uploaded PDFs in the browser (IndexedDB) so the chat and
// the Studio tools can use it later, and searches it for chat answers.
// Nothing is sent to a server. Falls back to memory if IndexedDB is blocked.
// ---------------------------------------------------------------------------
import { cleanText, STOP_WORDS } from './quiz-generator.js';

const DB_NAME = 'weiss-os-text';
const STORE = 'pages';
const memory = new Map();

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('no indexedDB'));
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    return undefined;
  });
}

async function run(mode, action) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = action(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveText(docId, pages) {
  memory.set(docId, pages);
  try {
    await run('readwrite', (store) => store.put(pages, docId));
  } catch {
    /* memory copy still works for this visit */
  }
}

export async function getText(docId) {
  if (memory.has(docId)) return memory.get(docId);
  try {
    const pages = await run('readonly', (store) => store.get(docId));
    if (pages) memory.set(docId, pages);
    return pages ?? null;
  } catch {
    return null;
  }
}

export async function listIndexedIds() {
  try {
    const keys = await run('readonly', (store) => store.getAllKeys());
    return [...new Set([...(keys ?? []), ...memory.keys()])];
  } catch {
    return [...memory.keys()];
  }
}

export async function deleteText(docId) {
  memory.delete(docId);
  try {
    await run('readwrite', (store) => store.delete(docId));
  } catch {
    /* ignore */
  }
}

export async function clearText() {
  memory.clear();
  try {
    await run('readwrite', (store) => store.clear());
  } catch {
    /* ignore */
  }
}

/* ------------------------------- Search ------------------------------- */
const QUESTION_WORDS = new Set(
  'what which explain describe define tell about difference differences between give list how does mean meaning example examples briefly please note notes pdf pdfs document documents source sources say says why when where who whom'.split(' '),
);

const tokens = (text) => (text.toLowerCase().match(/[a-z][a-z0-9-]{2,}/g) ?? []);
const stem = (w) => w.replace(/(ies|es|s)$/, '');

function sentencesOf(pageText) {
  return cleanText(pageText)
    .split(/(?<=[.!?])\s+(?=[A-Z0-9])/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 30 && s.length <= 360);
}

/**
 * Keyword search (no AI). Returns the best matching sentences from the PDFs.
 * @param {string} question
 * @param {{ doc: object, pages: {page:number,text:string}[] }[]} entries
 */
export function searchSources(question, entries, limit = 3) {
  const terms = [...new Set(tokens(question).filter((w) => !STOP_WORDS.has(w) && !QUESTION_WORDS.has(w)))];
  if (!terms.length) return [];
  const termStems = terms.map(stem);

  const all = [];
  entries.forEach(({ doc, pages }) =>
    pages.forEach(({ page, text }) =>
      sentencesOf(text).forEach((sentence) => all.push({ doc, page, sentence, stems: new Set(tokens(sentence).map(stem)) })),
    ),
  );
  if (!all.length) return [];

  // Rarer words count for more.
  const idf = termStems.map((t) => Math.log(1 + all.length / (1 + all.filter((s) => s.stems.has(t)).length)));
  const needed = Math.ceil(terms.length / 2);
  const isDefinition = /^(?:an?|the)?\s*\S+(?:\s+\S+){0,3}?\s+(?:is|are|means|refers to)\b/i;

  const scored = all
    .map((item) => {
      let score = 0;
      let matched = 0;
      termStems.forEach((t, i) => {
        if (item.stems.has(t)) {
          score += idf[i];
          matched += 1;
        }
      });
      // A sentence that DEFINES the term is the best answer to "what is X?".
      if (matched && isDefinition.test(item.sentence)) {
        const subject = item.sentence.split(/\s+(?:is|are|means|refers to)\s+/i)[0];
        if (tokens(subject).map(stem).some((t) => termStems.includes(t))) score *= 1.5;
      }
      return { ...item, score, matched };
    })
    .filter((s) => s.matched >= needed)
    .sort((a, b) => b.score - a.score);

  const perPage = new Map();
  const picked = [];
  for (const s of scored) {
    const key = `${s.doc.id}:${s.page}`;
    if ((perPage.get(key) ?? 0) >= 2 || picked.some((p) => p.sentence === s.sentence)) continue;
    perPage.set(key, (perPage.get(key) ?? 0) + 1);
    picked.push({ docId: s.doc.id, doc: s.doc.title, page: s.page, sentence: s.sentence, score: s.score });
    if (picked.length >= limit) break;
  }
  return picked;
}
