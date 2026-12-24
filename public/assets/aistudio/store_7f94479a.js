// ---------------------------------------------------------------------------
// Local demo storage.
// Everything is saved in this browser's localStorage under the "weiss-os:" prefix.
// It is NOT secure account storage: anyone using this browser can read it,
// and it disappears if the browser data is cleared. Do not store secrets here.
// ---------------------------------------------------------------------------
import { emit } from '../utils/events.js';
import { uid } from '../utils/dom.js';
import { deleteText, clearText } from '../services/text-index.js';
import { seedDocuments, seedTasks, seedActivity, DEMO_FLASHCARDS } from './demo-data.js';

const NS = 'weiss-os:';
const DEFAULT_SETTINGS = {
  name: 'Nandeesh',
  sidebarCollapsed: false,
  reduceMotion: false,
  libraryView: 'grid',
};

// In-memory cache so the app still works if localStorage is blocked.
const cache = new Map();

function readRaw(key) {
  try {
    const raw = localStorage.getItem(NS + key);
    return raw === null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

function writeRaw(key, value) {
  try {
    localStorage.setItem(NS + key, JSON.stringify(value));
  } catch {
    /* storage full or blocked - the cache keeps the demo working */
  }
}

function load(key, makeSeed) {
  if (cache.has(key)) return cache.get(key);
  let value = readRaw(key);
  if (value === null) {
    value = makeSeed();
    writeRaw(key, value);
  }
  cache.set(key, value);
  return value;
}

function save(key, value) {
  cache.set(key, value);
  writeRaw(key, value);
  emit('data:changed', { key });
}

/* ------------------------------ Settings ------------------------------ */
export const getSettings = () => ({ ...DEFAULT_SETTINGS, ...load('settings', () => ({})) });

export function updateSettings(patch) {
  const next = { ...getSettings(), ...patch };
  cache.set('settings', next);
  writeRaw('settings', next);
  emit('settings', next);
}

/* -------------------------------- Tasks ------------------------------- */
export const getTasks = () => load('tasks', seedTasks);

export function addTask(fields) {
  const task = { id: uid('task'), done: false, ...fields };
  save('tasks', [...getTasks(), task]);
  return task;
}

export function updateTask(id, patch) {
  save('tasks', getTasks().map((t) => (t.id === id ? { ...t, ...patch } : t)));
}

export function toggleTask(id) {
  const task = getTasks().find((t) => t.id === id);
  if (!task) return;
  updateTask(id, { done: !task.done });
  if (!task.done) logActivity('task', `Completed "${task.title}"`);
}

export function deleteTask(id) {
  save('tasks', getTasks().filter((t) => t.id !== id));
}

/* ------------------------------ Documents ----------------------------- */
export const getDocuments = () => load('documents', seedDocuments);

export function setDocuments(docs) {
  save('documents', docs);
}

export function addDocument(doc) {
  save('documents', [doc, ...getDocuments()]);
  logActivity('upload', `Added ${doc.title}`);
}

export function updateDocument(id, patch) {
  save('documents', getDocuments().map((d) => (d.id === id ? { ...d, ...patch } : d)));
}

export function removeDocument(id) {
  deleteText(id);
  if (getGeneratedQuizzes()[id]) removeGeneratedQuiz(id);
  save('documents', getDocuments().filter((d) => d.id !== id));
}

/* ------------------- Quizzes generated from PDFs ---------------------- */
// Keyed by document id. Only the questions are stored, never the PDF text.
export const getGeneratedQuizzes = () => load('generatedQuizzes', () => ({}));

export function saveGeneratedQuiz(docId, quiz) {
  save('generatedQuizzes', { ...getGeneratedQuizzes(), [docId]: quiz });
}

export function removeGeneratedQuiz(docId) {
  const { [docId]: removed, ...rest } = getGeneratedQuizzes();
  save('generatedQuizzes', rest);
}

/* ----------------------------- Flashcards ----------------------------- */
export const getCustomCards = () => load('customCards', () => []);
export const getAllCards = () => [...DEMO_FLASHCARDS, ...getCustomCards()];

export function addCard({ subject, front, back }) {
  const created = { id: uid('card'), subject, front, back, custom: true };
  save('customCards', [...getCustomCards(), created]);
  return created;
}

export function addCards(list) {
  const created = list.map((c) => ({ id: uid('card'), custom: true, ...c }));
  save('customCards', [...getCustomCards(), ...created]);
  return created;
}

export const getCardProgress = () => load('cardProgress', () => ({}));

export function setCardStatus(id, status) {
  save('cardProgress', { ...getCardProgress(), [id]: status });
}

/* -------------------------- Quizzes and stats ------------------------- */
export const getQuizBest = () => load('quizBest', () => ({}));

export function setQuizBest(quizId, score, total) {
  const best = getQuizBest()[quizId];
  if (best && best.score / best.total >= score / total) return;
  save('quizBest', { ...getQuizBest(), [quizId]: { score, total } });
}

export const getStats = () => load('stats', () => ({ sessions: 24 }));

export function bumpSessions() {
  save('stats', { ...getStats(), sessions: getStats().sessions + 1 });
}

/* ------------------------------- Activity ----------------------------- */
export const getActivity = () => load('activity', seedActivity);

export function logActivity(type, text) {
  const entry = { id: uid('act'), type, text, ts: Date.now() };
  save('activity', [entry, ...getActivity()].slice(0, 30));
}

/* ----------------------- Sources and Studio items --------------------- */
// New documents are selected by default, so we remember the ones switched OFF.
export const getDeselected = () => load('deselected', () => []);
export const setDeselected = (ids) => save('deselected', ids);

export function getSelectedDocs() {
  const off = new Set(getDeselected());
  return getDocuments().filter((d) => !off.has(d.id));
}

// Things made in the Studio panel (report, mind map, ...). Only small results are kept.
export const getStudioItems = () => load('studioItems', () => []);

export function addStudioItem(item) {
  const saved = { id: uid('studio'), createdAt: Date.now(), ...item };
  save('studioItems', [saved, ...getStudioItems()].slice(0, 30));
  return saved;
}

export function removeStudioItem(id) {
  save('studioItems', getStudioItems().filter((i) => i.id !== id));
}

/* ---------------------------- Notifications --------------------------- */
export const getNotificationsRead = () => load('notifRead', () => false);
export const setNotificationsRead = (value) => save('notifRead', value);

/* -------------------------------- Reset ------------------------------- */
export function resetAll() {
  cache.clear();
  clearText();
  try {
    Object.keys(localStorage)
      .filter((k) => k.startsWith(NS))
      .forEach((k) => localStorage.removeItem(k));
  } catch {
    /* ignore */
  }
  emit('settings', getSettings());
  emit('data:changed', { key: 'all' });
}
