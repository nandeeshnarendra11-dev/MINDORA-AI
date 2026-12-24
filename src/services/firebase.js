// ---------------------------------------------------------------------------
// Firebase SDK initialization (Auth, Firestore, Storage) for MINDORA AI.
// Uses explicit database ID from firebase-applet-config.json (never "(default)").
// ---------------------------------------------------------------------------
import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { getFirestore, doc, getDocFromServer } from 'firebase/firestore';
import {
  getStorage,
  ref as storageRef,
  uploadBytesResumable,
  getDownloadURL,
  deleteObject,
  getBlob,
} from 'firebase/storage';
import firebaseConfig from '../../firebase-applet-config.json';

const MAX_STORAGE_PDF_BYTES = 25 * 1024 * 1024;

export const isFirebaseConfigured = Boolean(
  firebaseConfig &&
    firebaseConfig.apiKey &&
    firebaseConfig.projectId &&
    firebaseConfig.firestoreDatabaseId &&
    !String(firebaseConfig.projectId).startsWith('YOUR_'),
);

export const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const storage = getStorage(app);

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
};

export function sanitizeFirestoreId(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
  return cleaned || `id_${Date.now()}`;
}

export function handleFirestoreError(error, operationType, path) {
  const user = auth.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: user?.uid ?? null,
      email: user?.email ?? null,
      emailVerified: Boolean(user?.emailVerified),
      isAnonymous: Boolean(user?.isAnonymous),
      tenantId: user?.tenantId ?? null,
      providerInfo: Array.isArray(user?.providerData)
        ? user.providerData.map((provider) => ({
            providerId: provider.providerId,
            email: provider.email,
          }))
        : [],
    },
    operationType,
    path,
  };
  const payload = JSON.stringify(errInfo);
  console.error('Firestore Error:', payload);
  return new Error(payload);
}

let connectionCheckStarted = false;
export async function testConnection() {
  if (typeof window === 'undefined' || connectionCheckStarted || !isFirebaseConfigured) return;
  connectionCheckStarted = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration (Firestore appears offline).');
    }
    // Permission-denied on the probe path is expected when rules default-deny unknown docs.
  }
}

if (typeof window !== 'undefined') {
  testConnection();
}

export async function getIdTokenHeader() {
  const user = auth.currentUser;
  if (!user) return {};
  try {
    const token = await user.getIdToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch (err) {
    console.warn('Could not retrieve Firebase ID token:', err instanceof Error ? err.message : err);
    return {};
  }
}

export function getFirebaseConfigSummary() {
  return {
    projectId: firebaseConfig?.projectId || '',
    authDomain: firebaseConfig?.authDomain || '',
    storageBucket: firebaseConfig?.storageBucket || '',
    databaseId: firebaseConfig?.firestoreDatabaseId || '',
  };
}

export function formatStorageError(error) {
  const code = error?.code || '';
  if (code === 'storage/unauthorized') {
    return 'Firebase Storage denied access. Make sure Storage is enabled and storage.rules are deployed.';
  }
  if (code === 'storage/bucket-not-found' || code === 'storage/project-not-found') {
    return 'Firebase Storage is not initialized yet for this project. Enable Storage in the Firebase Console to persist raw PDF files.';
  }
  if (code === 'storage/retry-limit-exceeded' || code === 'storage/unknown') {
    return 'Could not upload PDF to Firebase Storage right now. Local text extraction still succeeded.';
  }
  if (code === 'storage/quota-exceeded') {
    return 'Firebase Storage quota exceeded for this project.';
  }
  return error instanceof Error ? error.message : 'PDF cloud upload unavailable.';
}

/**
 * Uploads a PDF to Firebase Storage under `users/{uid}/documents/{docId}.pdf`.
 * Rejects non-PDF files and files larger than 25 MB.
 */
export async function uploadPdfToStorage(uid, docId, file, onProgress = () => {}) {
  if (!uid) throw new Error('Sign in to upload PDFs to cloud storage.');
  if (!file) throw new Error('No PDF file provided.');

  const isPdf = file.type === 'application/pdf' || String(file.name || '').toLowerCase().endsWith('.pdf');
  if (!isPdf) throw new Error('Only PDF files can be uploaded to cloud storage.');
  if (file.size <= 0) throw new Error('The selected PDF file is empty.');
  if (file.size > MAX_STORAGE_PDF_BYTES) {
    throw new Error('PDF file exceeds the 25 MB cloud storage limit.');
  }

  const safeDocId = sanitizeFirestoreId(docId);
  const storagePath = `users/${uid}/documents/${safeDocId}.pdf`;
  const fileRef = storageRef(storage, storagePath);

  await new Promise((resolve, reject) => {
    const task = uploadBytesResumable(fileRef, file, {
      contentType: 'application/pdf',
      customMetadata: {
        originalName: String(file.name || `${safeDocId}.pdf`).slice(0, 200),
      },
    });
    task.on(
      'state_changed',
      (snapshot) => {
        if (snapshot.totalBytes > 0) {
          onProgress(Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100));
        }
      },
      (err) => reject(err),
      () => resolve(),
    );
  });

  const downloadUrl = await getDownloadURL(fileRef);
  return {
    storagePath,
    downloadUrl,
    contentType: 'application/pdf',
  };
}

export async function deletePdfFromStorage(storagePath) {
  if (!storagePath || !auth.currentUser) return;
  try {
    await deleteObject(storageRef(storage, storagePath));
  } catch (err) {
    const code = err?.code || '';
    if (code !== 'storage/object-not-found') {
      console.warn('Could not delete PDF from Firebase Storage:', formatStorageError(err));
    }
  }
}

export async function fetchPdfBlobFromStorage(storagePath) {
  if (!storagePath || !auth.currentUser) return null;
  const fileRef = storageRef(storage, storagePath);
  return getBlob(fileRef);
}

export async function getStorageDownloadUrl(storagePath) {
  if (!storagePath || !auth.currentUser) return null;
  const fileRef = storageRef(storage, storagePath);
  return getDownloadURL(fileRef);
}
