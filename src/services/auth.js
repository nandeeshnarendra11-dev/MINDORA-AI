// ---------------------------------------------------------------------------
// Real Firebase Authentication & User Profile Service for MINDORA AI.
// Supports Email/Password registration & login, Google Sign-In, password reset,
// email verification, persistent sessions, and Firestore /users/{uid} profiles.
// ---------------------------------------------------------------------------
import {
  onAuthStateChanged,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  getAdditionalUserInfo,
  signOut,
  sendPasswordResetEmail,
  sendEmailVerification,
  updateProfile,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
} from 'firebase/auth';
import { doc, getDoc, setDoc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db, googleProvider, OperationType, handleFirestoreError, getIdTokenHeader } from './firebase.js';
import { emit } from '../utils/events.js';

let currentUser = null;
let currentProfile = null;
let authReady = false;
let initStarted = false;
let readyResolve = null;
const readyPromise = new Promise((resolve) => {
  readyResolve = resolve;
});

function resolveProviderId(user) {
  if (!user) return 'password';
  const ids = (user.providerData || []).map((p) => p.providerId);
  if (ids.includes('google.com')) return 'google.com';
  return 'password';
}

function buildPublicUser() {
  if (!currentUser) return null;
  const provider = currentProfile?.authProvider || resolveProviderId(currentUser);
  return {
    uid: currentUser.uid,
    fullName: currentProfile?.fullName || currentUser.displayName || currentUser.email?.split('@')[0] || 'Student',
    email: currentUser.email || currentProfile?.email || '',
    photoURL: currentProfile?.photoURL || currentUser.photoURL || null,
    authProvider: provider,
    emailVerified: Boolean(currentUser.emailVerified),
    preferences: currentProfile?.preferences || {},
    createdAt: currentProfile?.createdAt || null,
    lastLoginAt: currentProfile?.lastLoginAt || null,
  };
}

function notifyAuthChanged() {
  emit('auth:changed', buildPublicUser());
}

const welcomeEmailInFlight = new Set();

/**
 * Triggers the backend welcome email endpoint at most once per newly created user.
 * Never throws so an email outage can never block account creation.
 */
async function triggerWelcomeEmailOnce(user, fullName = '') {
  const uid = user?.uid;
  if (!uid || !user?.email) return { sent: false, skipped: true };
  if (currentProfile?.welcomeEmailSent === true) return { sent: false, alreadySent: true };
  if (welcomeEmailInFlight.has(uid)) return { sent: false, skipped: true };

  welcomeEmailInFlight.add(uid);
  try {
    const authHeader = await getIdTokenHeader();
    if (!authHeader.Authorization) return { sent: false, skipped: true };

    const response = await fetch('/api/email/welcome', {
      method: 'POST',
      headers: {
        ...authHeader,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fullName: String(fullName || user.displayName || '').trim().slice(0, 80),
      }),
    });

    const data = await response.json().catch(() => ({}));
    if (response.ok && (data.sent === true || data.alreadySent === true)) {
      const path = `users/${uid}`;
      try {
        await updateDoc(doc(db, 'users', uid), {
          welcomeEmailSent: true,
          welcomeEmailSentAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        currentProfile = {
          ...(currentProfile || {}),
          welcomeEmailSent: true,
          welcomeEmailSentAt: new Date(),
        };
      } catch (err) {
        console.warn('Could not persist welcomeEmailSent flag:', handleFirestoreError(err, OperationType.UPDATE, path).message);
      }
      return { sent: Boolean(data.sent), alreadySent: Boolean(data.alreadySent) };
    }

    if (!response.ok) {
      console.warn('Welcome email delivery failed (signup unaffected):', data.detail || response.status);
    }
    return { sent: false, skipped: Boolean(data.skipped), error: data.detail || '' };
  } catch (err) {
    console.warn('Welcome email request failed (signup unaffected):', err instanceof Error ? err.message : err);
    return { sent: false, error: err instanceof Error ? err.message : 'Network error' };
  } finally {
    welcomeEmailInFlight.delete(uid);
  }
}

/**
 * Ensures a Firestore profile exists at `/users/{uid}` without overwriting existing records
 * or creating duplicates. Returns `{ profile, created }`.
 */
async function ensureUserProfile(user, { fullName = '', authProvider = null, isNewSignup = false } = {}) {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const provider = authProvider || resolveProviderId(user);
  const resolvedName = String(
    fullName || user.displayName || user.email?.split('@')[0]?.replace(/[._-]+/g, ' ') || 'Student',
  )
    .trim()
    .slice(0, 120);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const profileData = {
        uid: user.uid,
        fullName: resolvedName || 'Student',
        email: String(user.email || '').trim().slice(0, 254),
        photoURL: user.photoURL ? String(user.photoURL).slice(0, 1000) : null,
        authProvider: provider === 'google.com' ? 'google.com' : 'password',
        preferences: {},
        welcomeEmailSent: false,
        welcomeEmailSentAt: null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        lastLoginAt: serverTimestamp(),
      };
      await setDoc(ref, profileData);
      currentProfile = {
        ...profileData,
        createdAt: new Date(),
        updatedAt: new Date(),
        lastLoginAt: new Date(),
      };
      return { profile: currentProfile, created: true };
    }

    const existing = snap.data() || {};
    const patch = {
      lastLoginAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (!existing.fullName && resolvedName) patch.fullName = resolvedName;
    if (!existing.photoURL && user.photoURL) patch.photoURL = String(user.photoURL).slice(0, 1000);
    if (isNewSignup && fullName && fullName !== existing.fullName) {
      patch.fullName = resolvedName;
    }
    if (existing.authProvider !== 'google.com' && provider === 'google.com') {
      patch.authProvider = 'google.com';
    }
    await updateDoc(ref, patch);
    currentProfile = {
      ...existing,
      fullName: patch.fullName ?? existing.fullName ?? resolvedName,
      photoURL: patch.photoURL ?? existing.photoURL ?? user.photoURL ?? null,
      authProvider: patch.authProvider ?? existing.authProvider ?? provider,
      lastLoginAt: new Date(),
      updatedAt: new Date(),
    };
    return { profile: currentProfile, created: false };
  } catch (err) {
    throw handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function loadUserProfile(uid) {
  if (!uid) return null;
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (snap.exists()) {
      currentProfile = snap.data();
      notifyAuthChanged();
      return currentProfile;
    }
    return null;
  } catch (err) {
    console.warn('Could not load user profile:', handleFirestoreError(err, OperationType.GET, path).message);
    return null;
  }
}

export function initAuthListener(onChange) {
  if (initStarted) return () => {};
  initStarted = true;

  const unsubscribe = onAuthStateChanged(auth, async (user) => {
    currentUser = user;
    if (user) {
      try {
        await loadUserProfile(user.uid);
        if (!currentProfile) {
          await ensureUserProfile(user);
        }
      } catch (err) {
        console.warn('Profile sync warning on auth state change:', err instanceof Error ? err.message : err);
      }
    } else {
      currentProfile = null;
    }

    if (!authReady) {
      authReady = true;
      readyResolve?.(buildPublicUser());
    }
    notifyAuthChanged();
    if (typeof onChange === 'function') {
      onChange(buildPublicUser());
    }
  });

  return unsubscribe;
}

export function waitForAuthReady() {
  return readyPromise;
}

export function isAuthReady() {
  return authReady;
}

export function isAuthenticated() {
  return Boolean(currentUser);
}

export function getCurrentUser() {
  return buildPublicUser();
}

export function getCurrentUid() {
  return currentUser?.uid ?? null;
}

export function mapAuthError(error) {
  const code = error?.code || '';
  switch (code) {
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Try signing in instead.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Incorrect email or password. Please check your credentials and try again.';
    case 'auth/weak-password':
      return 'Password is too weak. Use at least 8 characters with letters and numbers.';
    case 'auth/user-disabled':
      return 'This account has been disabled. Please contact support.';
    case 'auth/too-many-requests':
      return 'Too many failed attempts. Please wait a few minutes and try again.';
    case 'auth/network-request-failed':
      return 'Network error while connecting to Firebase Authentication. Check your connection and retry.';
    case 'auth/popup-closed-by-user':
      return 'Google Sign-In was cancelled before completing.';
    case 'auth/cancelled-popup-request':
      return 'Another sign-in window is already open. Please finish or close it first.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the Google Sign-In popup. Please allow popups for this site and try again.';
    case 'auth/account-exists-with-different-credential':
      return 'An account already exists with this email using a different sign-in method.';
    case 'auth/operation-not-allowed':
      return 'This sign-in method is not enabled yet in Firebase Console. Enable Email/Password (or Google) under Authentication → Sign-in method.';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized for Firebase Authentication. Add it under Firebase Console → Authentication → Settings → Authorized domains.';
    case 'auth/requires-recent-login':
      return 'Please sign out and sign in again to complete this action.';
    default:
      if (error instanceof Error && error.message && !error.message.startsWith('{')) {
        return error.message;
      }
      return 'Authentication failed. Please try again.';
  }
}

export async function registerWithEmail({ fullName, email, password }) {
  const cleanName = String(fullName || '').trim().slice(0, 120);
  const cleanEmail = String(email || '').trim().toLowerCase();

  await setPersistence(auth, browserLocalPersistence);
  const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
  const user = cred.user;

  if (cleanName) {
    await updateProfile(user, { displayName: cleanName });
  }

  let verificationSent = false;
  try {
    await sendEmailVerification(user);
    verificationSent = true;
  } catch (err) {
    console.warn('Could not send verification email:', err instanceof Error ? err.message : err);
  }

  currentUser = user;
  await ensureUserProfile(user, {
    fullName: cleanName,
    authProvider: 'password',
    isNewSignup: true,
  });

  // Fire-and-forget safe one-time welcome email for newly created Email/Password account.
  // Delivery failure never blocks account registration.
  void triggerWelcomeEmailOnce(user, cleanName);

  notifyAuthChanged();
  return { user: buildPublicUser(), verificationSent };
}

export async function signInWithEmail({ email, password, rememberMe = true }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  await setPersistence(auth, rememberMe ? browserLocalPersistence : browserSessionPersistence);
  const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
  currentUser = cred.user;
  await ensureUserProfile(cred.user);
  notifyAuthChanged();
  return buildPublicUser();
}

export async function signInWithGoogle({ rememberMe = true } = {}) {
  await setPersistence(auth, rememberMe ? browserLocalPersistence : browserSessionPersistence);
  const cred = await signInWithPopup(auth, googleProvider);
  const additional = getAdditionalUserInfo(cred);
  currentUser = cred.user;
  const { created, profile } = await ensureUserProfile(cred.user, { authProvider: 'google.com' });

  // Send welcome email ONLY on first-time Google account creation, never on subsequent logins.
  if ((additional?.isNewUser === true || created === true) && profile?.welcomeEmailSent !== true) {
    void triggerWelcomeEmailOnce(cred.user, cred.user.displayName || profile?.fullName || '');
  }

  notifyAuthChanged();
  return buildPublicUser();
}

export async function sendPasswordReset(email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  await sendPasswordResetEmail(auth, cleanEmail);
}

export async function resendVerificationEmail() {
  if (!auth.currentUser) throw new Error('You must be signed in to verify your email.');
  await sendEmailVerification(auth.currentUser);
}

export async function refreshAuthUser() {
  if (!auth.currentUser) return null;
  await auth.currentUser.reload();
  currentUser = auth.currentUser;
  notifyAuthChanged();
  return buildPublicUser();
}

export async function updateUserProfileName(fullName) {
  if (!auth.currentUser) throw new Error('Not signed in.');
  const cleanName = String(fullName || '').trim().slice(0, 120);
  if (!cleanName) throw new Error('Display name cannot be empty.');
  await updateProfile(auth.currentUser, { displayName: cleanName });

  const path = `users/${auth.currentUser.uid}`;
  try {
    await updateDoc(doc(db, 'users', auth.currentUser.uid), {
      fullName: cleanName,
      updatedAt: serverTimestamp(),
    });
    currentProfile = { ...(currentProfile || {}), fullName: cleanName, updatedAt: new Date() };
    notifyAuthChanged();
  } catch (err) {
    throw handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateUserPreferences(preferences) {
  if (!auth.currentUser) return;
  const uid = auth.currentUser.uid;
  const path = `users/${uid}`;
  const cleanPrefs = {};
  const allowedKeys = [
    'name',
    'sidebarCollapsed',
    'sourcesPanelCollapsed',
    'studioPanelCollapsed',
    'reduceMotion',
    'libraryView',
    'aiProvider',
  ];
  for (const key of allowedKeys) {
    if (preferences && preferences[key] !== undefined) {
      cleanPrefs[key] = preferences[key];
    }
  }
  try {
    await updateDoc(doc(db, 'users', uid), {
      preferences: cleanPrefs,
      updatedAt: serverTimestamp(),
    });
    currentProfile = { ...(currentProfile || {}), preferences: cleanPrefs, updatedAt: new Date() };
  } catch (err) {
    console.warn('Could not sync user preferences:', handleFirestoreError(err, OperationType.UPDATE, path).message);
  }
}

export async function logoutUser() {
  await signOut(auth);
  currentUser = null;
  currentProfile = null;
  notifyAuthChanged();
}

/* ------------------------ Client-side Form Validation ---------------------- */
export function validateEmail(email) {
  const value = String(email || '').trim();
  if (!value) return 'Please enter your email address.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)) {
    return 'Enter a valid email address (for example, alex@example.com).';
  }
  return '';
}

export function checkPasswordRules(password) {
  const value = String(password || '');
  return {
    minLength: value.length >= 8,
    hasLetter: /[a-zA-Z]/.test(value),
    hasNumber: /\d/.test(value),
  };
}

export function validatePassword(password, { strict = false } = {}) {
  const value = String(password || '');
  if (!value) return 'Please enter your password.';
  if (!strict) {
    return value.length < 6 ? 'Password must be at least 6 characters.' : '';
  }
  const rules = checkPasswordRules(value);
  if (!rules.minLength) return 'Password must be at least 8 characters long.';
  if (!rules.hasLetter || !rules.hasNumber) return 'Include at least one letter and one number.';
  return '';
}
