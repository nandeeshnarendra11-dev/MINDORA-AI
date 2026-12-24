// ---------------------------------------------------------------------------
// Per-user persistent storage backed by Cloud Firestore (/users/{uid}/...)
// with a synchronous user-scoped localStorage/in-memory cache so existing
// MINDORA AI views remain instant and compatible.
// ---------------------------------------------------------------------------
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  limit,
  serverTimestamp,
} from 'firebase/firestore';
import { emit } from '../utils/events.js';
import { uid as makeUid } from '../utils/dom.js';
import { deleteText, clearText } from '../services/text-index.js';
import {
  db,
  OperationType,
  handleFirestoreError,
  sanitizeFirestoreId,
  deletePdfFromStorage,
} from '../services/firebase.js';
import { updateUserPreferences } from '../services/auth.js';

const BASE_NS = 'weiss-os:';
const DEFAULT_SETTINGS = {
  name: '',
  sidebarCollapsed: false,
  sourcesPanelCollapsed: false,
  studioPanelCollapsed: false,
  reduceMotion: false,
  libraryView: 'grid',
  aiProvider: 'gemini',
};

let activeUid = null;
let hydrating = false;

// Track which Firestore doc IDs we know exist remotely so updates use updateDoc cleanly.
const remoteExisting = {
  notebooks: new Set(),
  documents: new Set(),
  threads: new Set(),
  flashcards: new Set(),
  quizzes: new Set(),
  exams: new Map(), // examId -> status
  tasks: new Set(),
  activity: new Set(),
};

// In-memory cache so the app stays synchronous and resilient if localStorage is blocked.
const cache = new Map();

function storageNs() {
  return activeUid ? `${BASE_NS}${activeUid}:` : `${BASE_NS}guest:`;
}

function readRaw(key) {
  if (!activeUid) return null;
  try {
    const raw = localStorage.getItem(storageNs() + key);
    return raw === null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

function writeRaw(key, value) {
  if (!activeUid) return;
  try {
    localStorage.setItem(storageNs() + key, JSON.stringify(value));
  } catch {
    /* storage full or blocked - the cache keeps the app working */
  }
}

function removeRaw(key) {
  if (!activeUid) return;
  try {
    localStorage.removeItem(storageNs() + key);
  } catch {
    /* ignore */
  }
}

function load(key, makeEmpty) {
  if (cache.has(key)) return cache.get(key);
  let value = readRaw(key);
  if (value === null) {
    value = makeEmpty();
    if (activeUid) writeRaw(key, value);
  }
  cache.set(key, value);
  return value;
}

function save(key, value) {
  cache.set(key, value);
  writeRaw(key, value);
  emit('data:changed', { key });
}

function clearRemoteTracking() {
  remoteExisting.notebooks.clear();
  remoteExisting.documents.clear();
  remoteExisting.threads.clear();
  remoteExisting.flashcards.clear();
  remoteExisting.quizzes.clear();
  remoteExisting.exams.clear();
  remoteExisting.tasks.clear();
  remoteExisting.activity.clear();
}

function stripUndefined(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function optStr(value, maxLen) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  return s ? s.slice(0, maxLen) : null;
}

function optNum(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function optStrList(value, maxSize = 12) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => String(item ?? '').trim())
    .filter(Boolean)
    .slice(0, maxSize);
}

function safeJsonMap(obj, maxKeys = 40) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  try {
    const clean = JSON.parse(JSON.stringify(obj));
    const keys = Object.keys(clean);
    if (keys.length <= maxKeys) return clean;
    const trimmed = {};
    for (const k of keys.slice(0, maxKeys)) trimmed[k] = clean[k];
    return trimmed;
  } catch {
    return null;
  }
}

function userCol(colName) {
  return collection(db, 'users', activeUid, colName);
}

function userDoc(colName, id) {
  return doc(db, 'users', activeUid, colName, sanitizeFirestoreId(id));
}

function bgFirestore(task) {
  if (!activeUid || hydrating) return;
  Promise.resolve()
    .then(task)
    .catch((err) => {
      console.warn('Background Firestore sync skipped:', err instanceof Error ? err.message : err);
    });
}

/* ------------------------- Per-entity Firestore sync ----------------------- */
function toNotebookPayload(nb, uid) {
  return stripUndefined({
    id: sanitizeFirestoreId(nb.id),
    ownerId: uid,
    title: String(nb.title || 'Untitled Notebook').trim().slice(0, 160),
    subject: optStr(nb.subject, 80),
    description: optStr(nb.description, 1000) ?? '',
    emoji: optStr(nb.emoji, 16),
    tags: optStrList(nb.tags, 12),
    docIds: optStrList(nb.docIds, 200),
    deselectedDocIds: optStrList(nb.deselectedDocIds, 200),
    activeThreadId: optStr(nb.activeThreadId, 128),
    pinned: Boolean(nb.pinned),
    clientUpdatedAt: optNum(nb.updatedAt) ?? Date.now(),
    lastAccessedAt: optNum(nb.lastAccessedAt) ?? Date.now(),
  });
}

function syncNotebookWrite(nb) {
  if (!activeUid || hydrating || !nb?.id) return;
  const uid = activeUid;
  const docId = sanitizeFirestoreId(nb.id);
  const path = `users/${uid}/notebooks/${docId}`;
  const full = toNotebookPayload(nb, uid);
  bgFirestore(async () => {
    try {
      const ref = doc(db, 'users', uid, 'notebooks', docId);
      if (remoteExisting.notebooks.has(docId)) {
        const { id: _id, ownerId: _ownerId, ...patch } = full;
        await updateDoc(ref, { ...patch, updatedAt: serverTimestamp() });
      } else {
        await setDoc(ref, { ...full, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
        remoteExisting.notebooks.add(docId);
      }
    } catch (err) {
      throw handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

function syncNotebookDelete(id) {
  if (!activeUid || hydrating || !id) return;
  const uid = activeUid;
  const docId = sanitizeFirestoreId(id);
  const path = `users/${uid}/notebooks/${docId}`;
  bgFirestore(async () => {
    try {
      await deleteDoc(doc(db, 'users', uid, 'notebooks', docId));
      remoteExisting.notebooks.delete(docId);
    } catch (err) {
      throw handleFirestoreError(err, OperationType.DELETE, path);
    }
  });
}

function toDocumentPayload(d, uid) {
  const sourceRaw = d.source;
  const source = ['local', 'web', 'demo', 'storage'].includes(sourceRaw) ? sourceRaw : 'local';
  return stripUndefined({
    id: sanitizeFirestoreId(d.id),
    ownerId: uid,
    title: String(d.title || 'Untitled.pdf').trim().slice(0, 240),
    subject: optStr(d.subject, 80),
    pages: optNum(d.pages),
    size: optNum(d.size),
    source,
    storagePath: optStr(d.storagePath, 500),
    downloadUrl: optStr(d.downloadUrl, 1500),
    contentType: optStr(d.contentType, 120),
    tags: optStrList(d.tags, 12),
    suggestedTags: optStrList(d.suggestedTags, 12),
    sourceUrl: optStr(d.sourceUrl, 1500),
    landingUrl: optStr(d.landingUrl, 1500),
    websiteName: optStr(d.websiteName, 200),
    domain: optStr(d.domain, 200),
    author: optStr(d.author, 200),
    publisher: optStr(d.publisher, 200),
    publishedDate: optStr(d.publishedDate, 64),
    description: optStr(d.description, 1500),
    sourceProvider: optStr(d.sourceProvider, 120),
    clientUpdatedAt: optNum(d.updatedAt) ?? Date.now(),
  });
}

function syncDocumentWrite(d) {
  if (!activeUid || hydrating || !d?.id) return;
  const uid = activeUid;
  const docId = sanitizeFirestoreId(d.id);
  const path = `users/${uid}/documents/${docId}`;
  const full = toDocumentPayload(d, uid);
  bgFirestore(async () => {
    try {
      const ref = doc(db, 'users', uid, 'documents', docId);
      if (remoteExisting.documents.has(docId)) {
        const { id: _id, ownerId: _ownerId, ...patch } = full;
        await updateDoc(ref, { ...patch, updatedAt: serverTimestamp() });
      } else {
        await setDoc(ref, { ...full, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
        remoteExisting.documents.add(docId);
      }
    } catch (err) {
      throw handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

function syncDocumentDelete(id) {
  if (!activeUid || hydrating || !id) return;
  const uid = activeUid;
  const docId = sanitizeFirestoreId(id);
  const path = `users/${uid}/documents/${docId}`;
  bgFirestore(async () => {
    try {
      await deleteDoc(doc(db, 'users', uid, 'documents', docId));
      remoteExisting.documents.delete(docId);
    } catch (err) {
      throw handleFirestoreError(err, OperationType.DELETE, path);
    }
  });
}

function sanitizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages.slice(-120).map((m) => {
    try {
      const clean = JSON.parse(JSON.stringify(m));
      if (clean && typeof clean === 'object') return clean;
    } catch {
      /* fallback below */
    }
    return {
      role: m?.role === 'user' ? 'user' : 'assistant',
      text: String(m?.text ?? '').slice(0, 6000),
      ts: Number(m?.ts) || Date.now(),
    };
  });
}

function syncThreadWrite(thread) {
  if (!activeUid || hydrating || !thread?.id) return;
  const uid = activeUid;
  const docId = sanitizeFirestoreId(thread.id);
  const path = `users/${uid}/threads/${docId}`;
  const full = {
    id: docId,
    ownerId: uid,
    notebookId: String(thread.notebookId || '__general__').slice(0, 128),
    title: String(thread.title || 'New conversation').trim().slice(0, 200) || 'New conversation',
    messages: sanitizeMessages(thread.messages),
    clientUpdatedAt: optNum(thread.updatedAt) ?? Date.now(),
  };
  bgFirestore(async () => {
    try {
      const ref = doc(db, 'users', uid, 'threads', docId);
      if (remoteExisting.threads.has(docId)) {
        await updateDoc(ref, {
          title: full.title,
          messages: full.messages,
          clientUpdatedAt: full.clientUpdatedAt,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, { ...full, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
        remoteExisting.threads.add(docId);
      }
    } catch (err) {
      throw handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

function syncThreadDelete(id) {
  if (!activeUid || hydrating || !id) return;
  const uid = activeUid;
  const docId = sanitizeFirestoreId(id);
  const path = `users/${uid}/threads/${docId}`;
  bgFirestore(async () => {
    try {
      await deleteDoc(doc(db, 'users', uid, 'threads', docId));
      remoteExisting.threads.delete(docId);
    } catch (err) {
      throw handleFirestoreError(err, OperationType.DELETE, path);
    }
  });
}

function syncFlashcardWrite(card, status = null) {
  if (!activeUid || hydrating || !card?.id) return;
  const uid = activeUid;
  const docId = sanitizeFirestoreId(card.id);
  const path = `users/${uid}/flashcards/${docId}`;
  const validStatus = ['new', 'learning', 'mastered', 'review'].includes(status) ? status : null;
  const full = stripUndefined({
    id: docId,
    ownerId: uid,
    subject: optStr(card.subject, 100),
    docId: optStr(card.docId, 128),
    front: String(card.front || '').trim().slice(0, 2000) || 'Card',
    back: String(card.back || '').trim().slice(0, 4000) || '-',
    status: validStatus,
    custom: Boolean(card.custom ?? true),
    clientCreatedAt: optNum(card.createdAt) ?? Date.now(),
  });
  bgFirestore(async () => {
    try {
      const ref = doc(db, 'users', uid, 'flashcards', docId);
      if (remoteExisting.flashcards.has(docId)) {
        await updateDoc(ref, {
          subject: full.subject ?? null,
          docId: full.docId ?? null,
          front: full.front,
          back: full.back,
          status: full.status ?? null,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, { ...full, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
        remoteExisting.flashcards.add(docId);
      }
    } catch (err) {
      throw handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

function syncFlashcardDelete(id) {
  if (!activeUid || hydrating || !id) return;
  const uid = activeUid;
  const docId = sanitizeFirestoreId(id);
  const path = `users/${uid}/flashcards/${docId}`;
  bgFirestore(async () => {
    try {
      await deleteDoc(doc(db, 'users', uid, 'flashcards', docId));
      remoteExisting.flashcards.delete(docId);
    } catch (err) {
      throw handleFirestoreError(err, OperationType.DELETE, path);
    }
  });
}

function syncQuizWrite(quizId, { docId = null, title = null, payload = null, bestScore = null, bestTotal = null } = {}) {
  if (!activeUid || hydrating || !quizId) return;
  const uid = activeUid;
  const id = sanitizeFirestoreId(quizId);
  const path = `users/${uid}/quizzes/${id}`;
  bgFirestore(async () => {
    try {
      const ref = doc(db, 'users', uid, 'quizzes', id);
      const safePayload = payload ? safeJsonMap(payload, 20) : null;
      if (remoteExisting.quizzes.has(id)) {
        const patch = stripUndefined({
          ...(docId !== undefined ? { docId: optStr(docId, 128) } : {}),
          ...(title !== undefined ? { title: optStr(title, 240) } : {}),
          ...(payload !== undefined && payload !== null ? { payload: safePayload } : {}),
          ...(bestScore !== undefined && bestScore !== null ? { bestScore: optNum(bestScore) } : {}),
          ...(bestTotal !== undefined && bestTotal !== null ? { bestTotal: optNum(bestTotal) } : {}),
          updatedAt: serverTimestamp(),
        });
        await updateDoc(ref, patch);
      } else {
        await setDoc(ref, {
          id,
          ownerId: uid,
          docId: optStr(docId, 128),
          title: optStr(title, 240),
          payload: safePayload,
          bestScore: optNum(bestScore),
          bestTotal: optNum(bestTotal),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        remoteExisting.quizzes.add(id);
      }
    } catch (err) {
      throw handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

function syncQuizDelete(quizId) {
  if (!activeUid || hydrating || !quizId) return;
  const uid = activeUid;
  const id = sanitizeFirestoreId(quizId);
  const path = `users/${uid}/quizzes/${id}`;
  bgFirestore(async () => {
    try {
      await deleteDoc(doc(db, 'users', uid, 'quizzes', id));
      remoteExisting.quizzes.delete(id);
    } catch (err) {
      throw handleFirestoreError(err, OperationType.DELETE, path);
    }
  });
}

function syncExamWrite(entry) {
  if (!activeUid || hydrating || !entry?.examId) return;
  const uid = activeUid;
  const id = sanitizeFirestoreId(entry.examId);
  const path = `users/${uid}/exams/${id}`;
  const provider = entry.provider === 'weiss' ? 'weiss' : 'gemini';
  const format = entry.format === 'written' ? 'written' : 'mcq';
  const status = entry.status === 'pending_evaluation' ? 'pending_evaluation' : 'completed';

  // Firestore rules lock completed exam records as terminal (immutable after grading).
  const prevStatus = remoteExisting.exams.get(id);
  if (prevStatus === 'completed') return;

  const full = stripUndefined({
    id,
    ownerId: uid,
    title: String(entry.title || 'Untitled Exam').trim().slice(0, 200),
    docId: optStr(entry.docId, 128),
    docTitle: optStr(entry.docTitle, 240),
    provider,
    format,
    status,
    totalMarks: optNum(entry.totalMarks),
    maxMarks: optNum(entry.maxMarks),
    percentage: optNum(entry.percentage),
    date: optNum(entry.date) ?? Date.now(),
    timeTakenSeconds: optNum(entry.timeTakenSeconds),
    evalError: optStr(entry.evalError, 1000),
    report: entry.report ? safeJsonMap(entry.report, 40) : null,
    answers: entry.answers ? safeJsonMap(entry.answers, 60) : null,
  });

  bgFirestore(async () => {
    try {
      const ref = doc(db, 'users', uid, 'exams', id);
      if (remoteExisting.exams.has(id)) {
        await updateDoc(ref, {
          status: full.status,
          totalMarks: full.totalMarks ?? null,
          maxMarks: full.maxMarks ?? null,
          percentage: full.percentage ?? null,
          date: full.date ?? null,
          timeTakenSeconds: full.timeTakenSeconds ?? null,
          evalError: full.evalError ?? null,
          report: full.report ?? null,
          answers: full.answers ?? null,
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(ref, { ...full, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      }
      remoteExisting.exams.set(id, status);
    } catch (err) {
      throw handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

function syncExamDelete(examId) {
  if (!activeUid || hydrating || !examId) return;
  const uid = activeUid;
  const id = sanitizeFirestoreId(examId);
  const path = `users/${uid}/exams/${id}`;
  bgFirestore(async () => {
    try {
      await deleteDoc(doc(db, 'users', uid, 'exams', id));
      remoteExisting.exams.delete(id);
    } catch (err) {
      throw handleFirestoreError(err, OperationType.DELETE, path);
    }
  });
}

function syncTaskWrite(task) {
  if (!activeUid || hydrating || !task?.id) return;
  const uid = activeUid;
  const id = sanitizeFirestoreId(task.id);
  const path = `users/${uid}/tasks/${id}`;
  const priority = ['high', 'medium', 'low'].includes(task.priority) ? task.priority : 'medium';
  const full = stripUndefined({
    id,
    ownerId: uid,
    title: String(task.title || 'Untitled Task').trim().slice(0, 240),
    subject: optStr(task.subject, 80),
    due: optStr(task.due, 40),
    priority,
    done: Boolean(task.done),
    notes: optStr(task.notes, 1500),
  });
  bgFirestore(async () => {
    try {
      const ref = doc(db, 'users', uid, 'tasks', id);
      if (remoteExisting.tasks.has(id)) {
        const { id: _id, ownerId: _ownerId, ...patch } = full;
        await updateDoc(ref, { ...patch, updatedAt: serverTimestamp() });
      } else {
        await setDoc(ref, { ...full, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
        remoteExisting.tasks.add(id);
      }
    } catch (err) {
      throw handleFirestoreError(err, OperationType.WRITE, path);
    }
  });
}

function syncTaskDelete(id) {
  if (!activeUid || hydrating || !id) return;
  const uid = activeUid;
  const docId = sanitizeFirestoreId(id);
  const path = `users/${uid}/tasks/${docId}`;
  bgFirestore(async () => {
    try {
      await deleteDoc(doc(db, 'users', uid, 'tasks', docId));
      remoteExisting.tasks.delete(docId);
    } catch (err) {
      throw handleFirestoreError(err, OperationType.DELETE, path);
    }
  });
}

function syncActivityCreate(entry) {
  if (!activeUid || hydrating || !entry?.id) return;
  const uid = activeUid;
  const id = sanitizeFirestoreId(entry.id);
  const path = `users/${uid}/activity/${id}`;
  bgFirestore(async () => {
    try {
      await setDoc(doc(db, 'users', uid, 'activity', id), {
        id,
        ownerId: uid,
        type: String(entry.type || 'info').trim().slice(0, 40),
        text: String(entry.text || 'Activity').trim().slice(0, 400),
        ts: Number(entry.ts) || Date.now(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      remoteExisting.activity.add(id);
    } catch (err) {
      throw handleFirestoreError(err, OperationType.CREATE, path);
    }
  });
}

/* --------------------- Auth Hydration & Session Isolation ------------------ */
export async function hydrateUserWorkspace(uid, authUser = null) {
  if (!uid) return;
  hydrating = true;
  activeUid = uid;
  cache.clear();
  clearRemoteTracking();

  try {
    const [
      profileSnap,
      nbSnap,
      docSnap,
      threadSnap,
      cardSnap,
      quizSnap,
      examSnap,
      taskSnap,
      actSnap,
    ] = await Promise.all([
      getDoc(doc(db, 'users', uid)).catch(() => null),
      getDocs(query(userCol('notebooks'), where('ownerId', '==', uid), limit(100))).catch((err) => {
        console.warn(handleFirestoreError(err, OperationType.LIST, `users/${uid}/notebooks`).message);
        return null;
      }),
      getDocs(query(userCol('documents'), where('ownerId', '==', uid), limit(200))).catch((err) => {
        console.warn(handleFirestoreError(err, OperationType.LIST, `users/${uid}/documents`).message);
        return null;
      }),
      getDocs(query(userCol('threads'), where('ownerId', '==', uid), limit(150))).catch((err) => {
        console.warn(handleFirestoreError(err, OperationType.LIST, `users/${uid}/threads`).message);
        return null;
      }),
      getDocs(query(userCol('flashcards'), where('ownerId', '==', uid), limit(300))).catch((err) => {
        console.warn(handleFirestoreError(err, OperationType.LIST, `users/${uid}/flashcards`).message);
        return null;
      }),
      getDocs(query(userCol('quizzes'), where('ownerId', '==', uid), limit(150))).catch((err) => {
        console.warn(handleFirestoreError(err, OperationType.LIST, `users/${uid}/quizzes`).message);
        return null;
      }),
      getDocs(query(userCol('exams'), where('ownerId', '==', uid), limit(60))).catch((err) => {
        console.warn(handleFirestoreError(err, OperationType.LIST, `users/${uid}/exams`).message);
        return null;
      }),
      getDocs(query(userCol('tasks'), where('ownerId', '==', uid), limit(150))).catch((err) => {
        console.warn(handleFirestoreError(err, OperationType.LIST, `users/${uid}/tasks`).message);
        return null;
      }),
      getDocs(query(userCol('activity'), where('ownerId', '==', uid), limit(40))).catch((err) => {
        console.warn(handleFirestoreError(err, OperationType.LIST, `users/${uid}/activity`).message);
        return null;
      }),
    ]);

    const profileData = profileSnap?.exists() ? profileSnap.data() : {};
    const remotePrefs = profileData?.preferences || {};
    const mergedSettings = {
      ...DEFAULT_SETTINGS,
      ...remotePrefs,
      name: remotePrefs.name || profileData?.fullName || authUser?.fullName || '',
    };
    cache.set('settings', mergedSettings);
    writeRaw('settings', mergedSettings);

    const notebooks = [];
    nbSnap?.forEach((d) => {
      const data = d.data();
      remoteExisting.notebooks.add(d.id);
      notebooks.push(
        normalizeNotebookRecord({
          ...data,
          id: data.id || d.id,
          updatedAt: data.clientUpdatedAt || Date.now(),
          createdAt: data.createdAt?.toMillis?.() || data.clientUpdatedAt || Date.now(),
        }),
      );
    });
    notebooks.sort((a, b) => (b.lastAccessedAt || b.updatedAt || 0) - (a.lastAccessedAt || a.updatedAt || 0));

    const documents = [];
    docSnap?.forEach((d) => {
      const data = d.data();
      remoteExisting.documents.add(d.id);
      documents.push(
        normalizeDocumentRecord({
          ...data,
          id: data.id || d.id,
          updatedAt: data.clientUpdatedAt || Date.now(),
        }),
      );
    });
    documents.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

    const threads = [];
    let generalChatMessages = [];
    threadSnap?.forEach((d) => {
      const data = d.data();
      remoteExisting.threads.add(d.id);
      if (d.id === 'general' || data.notebookId === '__general__') {
        generalChatMessages = Array.isArray(data.messages) ? data.messages : [];
      } else {
        threads.push({
          ...data,
          id: data.id || d.id,
          createdAt: data.createdAt?.toMillis?.() || data.clientUpdatedAt || Date.now(),
          updatedAt: data.clientUpdatedAt || Date.now(),
          messages: Array.isArray(data.messages) ? data.messages : [],
        });
      }
    });
    threads.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

    const cards = [];
    const cardProgress = {};
    cardSnap?.forEach((d) => {
      const data = d.data();
      remoteExisting.flashcards.add(d.id);
      cards.push({
        id: data.id || d.id,
        subject: data.subject ?? null,
        docId: data.docId ?? null,
        front: data.front || '',
        back: data.back || '',
        custom: Boolean(data.custom ?? true),
        createdAt: data.clientCreatedAt || Date.now(),
      });
      if (data.status) cardProgress[data.id || d.id] = data.status;
    });
    cards.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    const generatedQuizzes = {};
    const quizBest = {};
    quizSnap?.forEach((d) => {
      const data = d.data();
      remoteExisting.quizzes.add(d.id);
      const key = data.docId || data.id || d.id;
      if (data.payload) generatedQuizzes[key] = data.payload;
      if (typeof data.bestScore === 'number' && typeof data.bestTotal === 'number' && data.bestTotal > 0) {
        quizBest[key] = { score: data.bestScore, total: data.bestTotal };
      }
    });

    const examHistory = [];
    examSnap?.forEach((d) => {
      const data = d.data();
      remoteExisting.exams.set(d.id, data.status || 'completed');
      examHistory.push({
        ...data,
        examId: data.id || d.id,
        date: data.date || data.createdAt?.toMillis?.() || Date.now(),
      });
    });
    examHistory.sort((a, b) => (b.date || 0) - (a.date || 0));

    const tasks = [];
    taskSnap?.forEach((d) => {
      const data = d.data();
      remoteExisting.tasks.add(d.id);
      tasks.push({
        id: data.id || d.id,
        title: data.title || '',
        subject: data.subject ?? null,
        due: data.due ?? null,
        priority: data.priority || 'medium',
        done: Boolean(data.done),
        notes: data.notes || '',
      });
    });

    const activity = [];
    actSnap?.forEach((d) => {
      const data = d.data();
      remoteExisting.activity.add(d.id);
      activity.push({
        id: data.id || d.id,
        type: data.type || 'info',
        text: data.text || '',
        ts: Number(data.ts) || Date.now(),
      });
    });
    activity.sort((a, b) => (b.ts || 0) - (a.ts || 0));

    cache.set('notebooks', notebooks);
    writeRaw('notebooks', notebooks);
    cache.set('documents', documents);
    writeRaw('documents', documents);
    cache.set('threads', threads);
    writeRaw('threads', threads);
    cache.set('generalChat', generalChatMessages);
    writeRaw('generalChat', generalChatMessages);
    cache.set('cards', cards);
    writeRaw('cards', cards);
    cache.set('cardProgress', cardProgress);
    writeRaw('cardProgress', cardProgress);
    cache.set('generatedQuizzes', generatedQuizzes);
    writeRaw('generatedQuizzes', generatedQuizzes);
    cache.set('quizBest', quizBest);
    writeRaw('quizBest', quizBest);
    cache.set('examHistory', examHistory);
    writeRaw('examHistory', examHistory);
    cache.set('tasks', tasks);
    writeRaw('tasks', tasks);
    cache.set('activity', activity.slice(0, 30));
    writeRaw('activity', activity.slice(0, 30));

    // Create a clean default notebook once for brand-new accounts (no fake demo docs).
    hydrating = false;
    if (notebooks.length === 0 && nbSnap !== null) {
      createNotebook({
        title: 'General Study',
        description: 'Upload PDFs or start a conversation to build your personal study space.',
        tags: ['study'],
      });
    }

    emit('settings', getSettings());
    emit('chat:changed');
    emit('general-chat:changed');
    emit('data:changed', { key: 'all' });
  } finally {
    hydrating = false;
  }
}

export function clearUserSessionState() {
  activeUid = null;
  hydrating = false;
  cache.clear();
  clearRemoteTracking();
  emit('settings', getSettings());
  emit('chat:changed');
  emit('general-chat:changed');
  emit('data:changed', { key: 'all' });
}

/* ------------------------------ Settings ------------------------------ */
export const getSettings = () => ({ ...DEFAULT_SETTINGS, ...load('settings', () => ({})) });

export function updateSettings(patch) {
  const next = { ...getSettings(), ...patch };
  cache.set('settings', next);
  writeRaw('settings', next);
  if (activeUid && !hydrating) {
    bgFirestore(() => updateUserPreferences(next));
  }
  emit('settings', next);
}

export function getAiProvider() {
  return getSettings().aiProvider === 'weiss' ? 'weiss' : 'gemini';
}

export function setAiProvider(provider) {
  const normalized = provider === 'weiss' ? 'weiss' : 'gemini';
  if (getAiProvider() === normalized) return normalized;
  updateSettings({ aiProvider: normalized });
  emit('ai-provider:changed', normalized);
  return normalized;
}

/* -------------------------------- Tasks ------------------------------- */
export const getTasks = () => load('tasks', () => []);

export function addTask(fields) {
  const task = { id: makeUid('task'), done: false, ...fields };
  save('tasks', [...getTasks(), task]);
  syncTaskWrite(task);
  return task;
}

export function updateTask(id, patch) {
  let updated = null;
  const next = getTasks().map((t) => {
    if (t.id !== id) return t;
    updated = { ...t, ...patch };
    return updated;
  });
  save('tasks', next);
  if (updated) syncTaskWrite(updated);
}

export function toggleTask(id) {
  const task = getTasks().find((t) => t.id === id);
  if (!task) return;
  updateTask(id, { done: !task.done });
  if (!task.done) logActivity('task', `Completed "${task.title}"`);
}

export function deleteTask(id) {
  save('tasks', getTasks().filter((t) => t.id !== id));
  syncTaskDelete(id);
}

/* ------------------------------ Notebooks ----------------------------- */
function normalizeNotebookRecord(n) {
  if (!n || typeof n !== 'object') return n;
  return {
    ...n,
    subject: n.subject ?? null,
    tags: Array.isArray(n.tags) ? n.tags : [],
    docIds: Array.isArray(n.docIds) ? n.docIds : [],
    deselectedDocIds: Array.isArray(n.deselectedDocIds) ? n.deselectedDocIds : [],
  };
}

export const getNotebooks = () => load('notebooks', () => []).map(normalizeNotebookRecord);

export function getActiveNotebookId() {
  const list = getNotebooks();
  const saved = load('activeNotebookId', () => list[0]?.id ?? null);
  if (saved && list.some((n) => n.id === saved)) return saved;
  const fallback = list[0]?.id ?? null;
  if (fallback !== saved) {
    cache.set('activeNotebookId', fallback);
    writeRaw('activeNotebookId', fallback);
  }
  return fallback;
}

export function getNotebook(id) {
  return getNotebooks().find((n) => n.id === id) ?? null;
}

export function getActiveNotebook() {
  const id = getActiveNotebookId();
  return id ? getNotebook(id) : null;
}

export function setActiveNotebookId(id, { touch = true } = {}) {
  const nb = getNotebook(id);
  if (!nb) return null;
  cache.set('activeNotebookId', id);
  writeRaw('activeNotebookId', id);
  if (touch) {
    const now = Date.now();
    const updatedNb = { ...nb, lastAccessedAt: now };
    save(
      'notebooks',
      getNotebooks().map((n) => (n.id === id ? updatedNb : n)),
    );
    syncNotebookWrite(updatedNb);
  } else {
    emit('data:changed', { key: 'activeNotebookId' });
  }
  return getNotebook(id);
}

export function createNotebook({ title, subject = null, description = '', tags = [], docIds = [] }) {
  const now = Date.now();
  const nbId = makeUid('nb');
  const firstThread = {
    id: makeUid('thr'),
    notebookId: nbId,
    title: 'New conversation',
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
  const cleanTags = Array.isArray(tags)
    ? [...new Set(tags.map((t) => String(t || '').trim().replace(/^#+/, '').toLowerCase()).filter(Boolean))].slice(0, 8)
    : [];
  const nb = {
    id: nbId,
    title: String(title || 'Untitled Notebook').trim(),
    subject: subject || null,
    description: String(description || '').trim(),
    tags: cleanTags,
    docIds: [...new Set(docIds)],
    deselectedDocIds: [],
    activeThreadId: firstThread.id,
    pinned: false,
    createdAt: now,
    updatedAt: now,
    lastAccessedAt: now,
  };
  const threads = load('threads', () => []);
  cache.set('threads', [firstThread, ...threads]);
  writeRaw('threads', [firstThread, ...threads]);
  cache.set('activeNotebookId', nbId);
  writeRaw('activeNotebookId', nbId);
  save('notebooks', [nb, ...getNotebooks()]);
  syncNotebookWrite(nb);
  syncThreadWrite(firstThread);
  logActivity('notebook', `Created notebook "${nb.title}"`);
  return nb;
}

export function updateNotebook(id, patch) {
  const now = Date.now();
  let updated = null;
  const next = getNotebooks().map((n) => {
    if (n.id !== id) return n;
    updated = { ...n, ...patch, updatedAt: patch.updatedAt ?? now };
    return updated;
  });
  save('notebooks', next);
  if (updated) syncNotebookWrite(updated);
}

export function touchNotebook(id) {
  const now = Date.now();
  let updated = null;
  const next = getNotebooks().map((n) => {
    if (n.id !== id) return n;
    updated = { ...n, lastAccessedAt: now, updatedAt: now };
    return updated;
  });
  save('notebooks', next);
  if (updated) syncNotebookWrite(updated);
}

export function deleteNotebook(id) {
  const next = getNotebooks().filter((n) => n.id !== id);
  const removedThreads = load('threads', () => []).filter((t) => t.notebookId === id);
  const remainingThreads = load('threads', () => []).filter((t) => t.notebookId !== id);
  cache.set('threads', remainingThreads);
  writeRaw('threads', remainingThreads);
  if (getActiveNotebookId() === id) {
    const nextId = next[0]?.id ?? null;
    cache.set('activeNotebookId', nextId);
    writeRaw('activeNotebookId', nextId);
  }
  save('notebooks', next);
  syncNotebookDelete(id);
  removedThreads.forEach((t) => syncThreadDelete(t.id));
}

export function addDocToNotebook(notebookId, docId) {
  const nb = getNotebook(notebookId);
  if (!nb) return;
  if (nb.docIds.includes(docId)) return;
  updateNotebook(notebookId, { docIds: [docId, ...nb.docIds] });
}

export function removeDocFromNotebook(notebookId, docId) {
  const nb = getNotebook(notebookId);
  if (!nb) return;
  updateNotebook(notebookId, {
    docIds: nb.docIds.filter((id) => id !== docId),
    deselectedDocIds: (nb.deselectedDocIds || []).filter((id) => id !== docId),
  });
}

export function getNotebookDocs(notebookId) {
  const nb = getNotebook(notebookId);
  const docs = getDocuments();
  if (!nb) return docs;
  const set = new Set(nb.docIds || []);
  return docs.filter((d) => set.has(d.id));
}

export function getNotebookDeselected(notebookId) {
  const nb = getNotebook(notebookId);
  return nb ? nb.deselectedDocIds || [] : [];
}

export function setNotebookDeselected(notebookId, ids) {
  const nb = getNotebook(notebookId);
  if (!nb) return;
  updateNotebook(notebookId, { deselectedDocIds: [...new Set(ids)] });
}

export function getNotebookSelectedDocs(notebookId) {
  const nbDocs = getNotebookDocs(notebookId);
  const off = new Set(getNotebookDeselected(notebookId));
  return nbDocs.filter((d) => !off.has(d.id));
}

/* --------------------- Notebook Chat History Threads ------------------ */
export function getAllThreads() {
  return load('threads', () => []);
}

export function getThreads(notebookId) {
  return getAllThreads()
    .filter((t) => t.notebookId === notebookId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getThread(threadId) {
  return getAllThreads().find((t) => t.id === threadId) ?? null;
}

export function getActiveThread(notebookId) {
  const nb = getNotebook(notebookId);
  if (!nb) return null;
  const nbThreads = getThreads(notebookId);
  if (nb.activeThreadId) {
    const match = nbThreads.find((t) => t.id === nb.activeThreadId);
    if (match) return match;
  }
  if (nbThreads.length > 0) {
    updateNotebook(notebookId, { activeThreadId: nbThreads[0].id });
    return nbThreads[0];
  }
  return createThread(notebookId);
}

export function setActiveThreadId(notebookId, threadId) {
  const thread = getThread(threadId);
  if (!thread || thread.notebookId !== notebookId) return null;
  updateNotebook(notebookId, { activeThreadId: threadId, lastAccessedAt: Date.now() });
  emit('chat:changed');
  return thread;
}

export function createThread(notebookId, title = 'New conversation') {
  const now = Date.now();
  const thread = {
    id: makeUid('thr'),
    notebookId,
    title,
    createdAt: now,
    updatedAt: now,
    messages: [],
  };
  const next = [thread, ...getAllThreads()];
  cache.set('threads', next);
  writeRaw('threads', next);
  syncThreadWrite(thread);
  const nb = getNotebook(notebookId);
  if (nb) {
    const updatedNb = { ...nb, activeThreadId: thread.id, updatedAt: now, lastAccessedAt: now };
    const notebooks = getNotebooks().map((n) => (n.id === notebookId ? updatedNb : n));
    save('notebooks', notebooks);
    syncNotebookWrite(updatedNb);
  } else {
    emit('data:changed', { key: 'threads' });
  }
  emit('chat:changed');
  return thread;
}

export function updateThread(threadId, patch) {
  const now = Date.now();
  let updated = null;
  const next = getAllThreads().map((t) => {
    if (t.id !== threadId) return t;
    updated = { ...t, ...patch, updatedAt: patch.updatedAt ?? now };
    return updated;
  });
  save('threads', next);
  if (updated) syncThreadWrite(updated);
  emit('chat:changed');
}

export function deleteThread(threadId) {
  const target = getThread(threadId);
  if (!target) return;
  const remaining = getAllThreads().filter((t) => t.id !== threadId);
  cache.set('threads', remaining);
  writeRaw('threads', remaining);
  syncThreadDelete(threadId);
  const nb = getNotebook(target.notebookId);
  if (nb && nb.activeThreadId === threadId) {
    const fallback = remaining.filter((t) => t.notebookId === target.notebookId).sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (fallback) {
      updateNotebook(nb.id, { activeThreadId: fallback.id });
    } else {
      createThread(nb.id);
    }
  } else {
    emit('data:changed', { key: 'threads' });
  }
  emit('chat:changed');
}

export function appendThreadMessage(threadId, message) {
  const thread = getThread(threadId);
  if (!thread) return null;
  const now = Date.now();
  const stamped = { ts: now, ...message };
  const nextMessages = [...thread.messages, stamped];
  const isFirstUser = message.role === 'user' && thread.messages.filter((m) => m.role === 'user').length === 0;
  const autoTitle =
    isFirstUser && (!thread.title || thread.title === 'New conversation')
      ? message.text.trim().slice(0, 48) + (message.text.trim().length > 48 ? '...' : '')
      : thread.title;

  const updatedThread = { ...thread, title: autoTitle, messages: nextMessages, updatedAt: now };
  const nextThreads = getAllThreads().map((t) => (t.id === threadId ? updatedThread : t));
  cache.set('threads', nextThreads);
  writeRaw('threads', nextThreads);
  syncThreadWrite(updatedThread);

  const nb = getNotebook(thread.notebookId);
  if (nb) {
    const updatedNb = { ...nb, updatedAt: now, lastAccessedAt: now };
    const nextNotebooks = getNotebooks().map((n) => (n.id === thread.notebookId ? updatedNb : n));
    cache.set('notebooks', nextNotebooks);
    writeRaw('notebooks', nextNotebooks);
    syncNotebookWrite(updatedNb);
  }

  emit('data:changed', { key: 'threads' });
  emit('chat:changed');
  return stamped;
}

export function replaceThreadMessages(threadId, messages) {
  const now = Date.now();
  let updated = null;
  const nextThreads = getAllThreads().map((t) => {
    if (t.id !== threadId) return t;
    updated = { ...t, messages, updatedAt: now };
    return updated;
  });
  save('threads', nextThreads);
  if (updated) syncThreadWrite(updated);
  emit('chat:changed');
}

/* --------------------- Floating General AI Assistant Chat ------------- */
export function getGeneralChatMessages() {
  const list = load('generalChat', () => []);
  return Array.isArray(list) ? list : [];
}

export function appendGeneralChatMessage(message) {
  const stamped = { ts: Date.now(), ...message };
  const next = [...getGeneralChatMessages(), stamped];
  cache.set('generalChat', next);
  writeRaw('generalChat', next);
  syncThreadWrite({
    id: 'general',
    notebookId: '__general__',
    title: 'General AI Assistant',
    updatedAt: Date.now(),
    messages: next,
  });
  emit('general-chat:changed');
  return stamped;
}

export function replaceGeneralChatMessages(messages) {
  const next = Array.isArray(messages) ? messages : [];
  cache.set('generalChat', next);
  writeRaw('generalChat', next);
  syncThreadWrite({
    id: 'general',
    notebookId: '__general__',
    title: 'General AI Assistant',
    updatedAt: Date.now(),
    messages: next,
  });
  emit('general-chat:changed');
}

/* ------------------------------ Documents ----------------------------- */
function normalizeDocumentRecord(d) {
  if (!d || typeof d !== 'object') return d;
  return {
    ...d,
    subject: d.subject ?? null,
    tags: Array.isArray(d.tags) ? d.tags : [],
  };
}

export const getDocuments = () => load('documents', () => []).map(normalizeDocumentRecord);

export function setDocuments(docs) {
  const normalized = (Array.isArray(docs) ? docs : []).map(normalizeDocumentRecord);
  save('documents', normalized);
  normalized.forEach((d) => syncDocumentWrite(d));
}

export function addDocument(docRecord, { notebookId = null } = {}) {
  const normalized = normalizeDocumentRecord(docRecord);
  const docs = [normalized, ...getDocuments()];
  cache.set('documents', docs);
  writeRaw('documents', docs);
  syncDocumentWrite(normalized);

  const notebooks = getNotebooks();
  const targetNb =
    (notebookId && notebooks.find((n) => n.id === notebookId)) ||
    notebooks.find((n) => n.id === getActiveNotebookId()) ||
    notebooks[0];

  if (targetNb && !targetNb.docIds.includes(normalized.id)) {
    const now = Date.now();
    const updatedNb = { ...targetNb, docIds: [normalized.id, ...targetNb.docIds], updatedAt: now };
    const updatedNotebooks = notebooks.map((n) => (n.id === targetNb.id ? updatedNb : n));
    cache.set('notebooks', updatedNotebooks);
    writeRaw('notebooks', updatedNotebooks);
    syncNotebookWrite(updatedNb);
  }

  save('documents', docs);
  logActivity('upload', `Added ${normalized.title}`);
}

export function updateDocument(id, patch) {
  let updated = null;
  const next = getDocuments().map((d) => {
    if (d.id !== id) return d;
    updated = normalizeDocumentRecord({ ...d, ...patch, updatedAt: patch.updatedAt ?? Date.now() });
    return updated;
  });
  save('documents', next);
  if (updated) syncDocumentWrite(updated);
}

export function removeDocument(id) {
  const target = getDocuments().find((d) => d.id === id);
  deleteText(id);
  if (getGeneratedQuizzes()[id]) removeGeneratedQuiz(id);
  if (target?.storagePath) {
    bgFirestore(() => deletePdfFromStorage(target.storagePath));
  }
  const nextNotebooks = getNotebooks().map((n) => {
    const changed = (n.docIds || []).includes(id) || (n.deselectedDocIds || []).includes(id);
    if (!changed) return n;
    const updatedNb = {
      ...n,
      docIds: (n.docIds || []).filter((docId) => docId !== id),
      deselectedDocIds: (n.deselectedDocIds || []).filter((docId) => docId !== id),
    };
    syncNotebookWrite(updatedNb);
    return updatedNb;
  });
  cache.set('notebooks', nextNotebooks);
  writeRaw('notebooks', nextNotebooks);
  save('documents', getDocuments().filter((d) => d.id !== id));
  syncDocumentDelete(id);
}

/* ------------------- Quizzes generated from PDFs ---------------------- */
export const getGeneratedQuizzes = () => load('generatedQuizzes', () => ({}));

export function saveGeneratedQuiz(docId, quiz) {
  save('generatedQuizzes', { ...getGeneratedQuizzes(), [docId]: quiz });
  const best = getQuizBest()[docId] || null;
  syncQuizWrite(docId, {
    docId,
    title: quiz?.title || 'Generated Quiz',
    payload: quiz,
    bestScore: best?.score ?? null,
    bestTotal: best?.total ?? null,
  });
}

export function removeGeneratedQuiz(docId) {
  const { [docId]: removed, ...rest } = getGeneratedQuizzes();
  save('generatedQuizzes', rest);
  syncQuizDelete(docId);
}

/* ----------------------------- Flashcards ----------------------------- */
function loadCards() {
  if (cache.has('cards')) return cache.get('cards');
  let value = readRaw('cards');
  if (value === null) {
    value = [];
    if (activeUid) writeRaw('cards', value);
  }
  cache.set('cards', value);
  return value;
}

export const getCustomCards = () => loadCards();
export const getAllCards = () => loadCards();

export function addCard({ subject, front, back, docId = null }) {
  const created = { id: makeUid('card'), subject: subject || null, docId, front, back, custom: true, createdAt: Date.now() };
  save('cards', [created, ...loadCards()]);
  syncFlashcardWrite(created, 'new');
  return created;
}

export function addCards(list) {
  const now = Date.now();
  const created = list.map((c) => ({ id: makeUid('card'), custom: true, createdAt: now, ...c }));
  save('cards', [...created, ...loadCards()]);
  created.forEach((c) => syncFlashcardWrite(c, 'new'));
  return created;
}

export function deleteCard(id) {
  save('cards', loadCards().filter((c) => c.id !== id));
  syncFlashcardDelete(id);
}

export function deleteDeck(deckKey) {
  const cards = loadCards();
  const removed = [];
  const next = cards.filter((c) => {
    const key = c.subject && String(c.subject).trim() ? String(c.subject).trim() : '__general__';
    if (key === deckKey) {
      removed.push(c);
      return false;
    }
    return true;
  });
  save('cards', next);
  removed.forEach((c) => syncFlashcardDelete(c.id));
}

export const getCardProgress = () => load('cardProgress', () => ({}));

export function setCardStatus(id, status) {
  save('cardProgress', { ...getCardProgress(), [id]: status });
  const card = loadCards().find((c) => c.id === id);
  if (card) syncFlashcardWrite(card, status);
}

/* -------------------------- Quizzes and stats ------------------------- */
export const getQuizBest = () => load('quizBest', () => ({}));

export function setQuizBest(quizId, score, total) {
  const best = getQuizBest()[quizId];
  if (best && best.score / best.total >= score / total) return;
  save('quizBest', { ...getQuizBest(), [quizId]: { score, total } });
  const existingQuiz = getGeneratedQuizzes()[quizId] || null;
  syncQuizWrite(quizId, {
    docId: quizId,
    title: existingQuiz?.title || quizId,
    payload: existingQuiz,
    bestScore: score,
    bestTotal: total,
  });
}

export const getStats = () => load('stats', () => ({ sessions: 0 }));

export function bumpSessions() {
  save('stats', { ...getStats(), sessions: (getStats().sessions || 0) + 1 });
}

/* --------------------------- AI Exam Studio --------------------------- */
export const getActiveExam = () => load('activeExam', () => null);

export function saveActiveExam(exam) {
  save('activeExam', exam);
}

export function clearActiveExam() {
  cache.set('activeExam', null);
  removeRaw('activeExam');
  emit('data:changed', { key: 'activeExam' });
}

export const getExamHistory = () => load('examHistory', () => []);

export function upsertExamHistory(entry) {
  if (!entry || !entry.examId) return entry;
  const list = getExamHistory();
  const idx = list.findIndex((item) => item.examId === entry.examId);
  const merged = idx >= 0 ? { ...list[idx], ...entry } : entry;
  const next = idx >= 0 ? list.map((item, i) => (i === idx ? merged : item)) : [merged, ...list];
  save('examHistory', next.slice(0, 60));
  syncExamWrite(merged);
  return merged;
}

export function removeExamHistory(examId) {
  save('examHistory', getExamHistory().filter((item) => item.examId !== examId));
  syncExamDelete(examId);
}

export function getExamAnalysisCache(docId) {
  if (!docId) return null;
  const all = load('examAnalyses', () => ({}));
  return all[docId] || null;
}

export function saveExamAnalysisCache(docId, analysis) {
  if (!docId || !analysis) return;
  const all = { ...load('examAnalyses', () => ({})) };
  all[docId] = { ...analysis, cachedAt: Date.now() };
  const entries = Object.entries(all).sort((a, b) => (b[1]?.cachedAt || 0) - (a[1]?.cachedAt || 0)).slice(0, 15);
  save('examAnalyses', Object.fromEntries(entries));
}

/* ------------------------------- Activity ----------------------------- */
export const getActivity = () => load('activity', () => []);

export function logActivity(type, text) {
  const entry = { id: makeUid('act'), type, text, ts: Date.now() };
  save('activity', [entry, ...getActivity()].slice(0, 30));
  syncActivityCreate(entry);
}

/* ----------------------- Sources and Studio items --------------------- */
export const getDeselected = () => {
  const nb = getActiveNotebook();
  return nb ? nb.deselectedDocIds || [] : load('deselected', () => []);
};

export const setDeselected = (ids) => {
  const nb = getActiveNotebook();
  if (nb) {
    setNotebookDeselected(nb.id, ids);
  } else {
    save('deselected', ids);
  }
};

export function getSelectedDocs(notebookId = null) {
  const id = notebookId || getActiveNotebookId();
  if (id && getNotebook(id)) return getNotebookSelectedDocs(id);
  const off = new Set(getDeselected());
  return getDocuments().filter((d) => !off.has(d.id));
}

export function getStudioItems(notebookId = null) {
  const all = load('studioItems', () => []);
  if (!notebookId) return all;
  return all.filter((i) => !i.notebookId || i.notebookId === notebookId);
}

export function addStudioItem(item) {
  const nbId = item.notebookId ?? getActiveNotebookId();
  const saved = { id: makeUid('studio'), createdAt: Date.now(), notebookId: nbId, ...item };
  save('studioItems', [saved, ...load('studioItems', () => [])].slice(0, 50));
  return saved;
}

export function removeStudioItem(id) {
  save('studioItems', load('studioItems', () => []).filter((i) => i.id !== id));
}

/* ---------------------------- Notifications --------------------------- */
export const getNotificationsRead = () => load('notifRead', () => false);
export const setNotificationsRead = (value) => save('notifRead', value);

/* -------------------------------- Reset ------------------------------- */
export async function resetAll() {
  const uid = activeUid;
  const docsToDelete = [...getDocuments()];
  const ids = {
    notebooks: [...remoteExisting.notebooks],
    documents: [...remoteExisting.documents],
    threads: [...remoteExisting.threads],
    flashcards: [...remoteExisting.flashcards],
    quizzes: [...remoteExisting.quizzes],
    exams: [...remoteExisting.exams.keys()],
    tasks: [...remoteExisting.tasks],
    activity: [...remoteExisting.activity],
  };

  cache.clear();
  clearText();
  clearRemoteTracking();

  if (uid) {
    const prefix = `${BASE_NS}${uid}:`;
    try {
      Object.keys(localStorage)
        .filter((k) => k.startsWith(prefix))
        .forEach((k) => localStorage.removeItem(k));
    } catch {
      /* ignore */
    }

    const deletions = [];
    for (const [colName, docIds] of Object.entries(ids)) {
      for (const docId of docIds) {
        deletions.push(deleteDoc(doc(db, 'users', uid, colName, docId)).catch(() => {}));
      }
    }
    docsToDelete.forEach((d) => {
      if (d?.storagePath) deletions.push(deletePdfFromStorage(d.storagePath).catch(() => {}));
    });
    await Promise.allSettled(deletions);

    createNotebook({
      title: 'General Study',
      description: 'Upload PDFs or start a conversation to build your personal study space.',
      tags: ['study'],
    });
  }

  emit('settings', getSettings());
  emit('chat:changed');
  emit('general-chat:changed');
  emit('data:changed', { key: 'all' });
}
