import { icon, weissNotebookSymbol } from '../utils/icons.js';
import { escapeHtml, $ } from '../utils/dom.js';
import { toast } from '../components/toast.js';
import { openModal } from '../components/modal.js';
import {
  registerWithEmail,
  signInWithEmail,
  signInWithGoogle,
  sendPasswordReset,
  mapAuthError,
  validateEmail,
  validatePassword,
  checkPasswordRules,
} from '../services/auth.js';

function googleLogoSVG() {
  return `
    <svg class="google-mark" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47a5.54 5.54 0 0 1-2.4 3.63v3.01h3.88c2.27-2.09 3.54-5.17 3.54-8.88Z"/>
      <path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.94-2.91l-3.88-3.01c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.27v3.1A12 12 0 0 0 12 24Z"/>
      <path fill="#FBBC05" d="M5.28 14.28A7.2 7.2 0 0 1 4.9 12c0-.79.14-1.56.38-2.28v-3.1H1.27A12 12 0 0 0 0 12c0 1.94.46 3.77 1.27 5.38l4.01-3.1Z"/>
      <path fill="#EA4335" d="M12 4.77c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.27 6.62l4.01 3.1c.95-2.84 3.6-4.95 6.72-4.95Z"/>
    </svg>`;
}

function authShell({ title, subtitle, formHTML, footerHTML }) {
  return `
    <section class="auth-shell">
      <div class="auth-layout">
        <aside class="auth-aside glass glass--glow" aria-label="About MINDORA AI">
          <div class="auth-aside__top">
            <div class="auth-brand">
              <span class="auth-brand__mark">${weissNotebookSymbol(40)}</span>
              <div>
                <p class="auth-brand__name">MINDORA AI</p>
                <p class="auth-brand__tag">Study &amp; Knowledge Workspace</p>
              </div>
            </div>

            <h2 class="auth-aside__headline">One workspace for every subject, PDF, and study goal.</h2>
            <p class="muted auth-aside__copy">Upload PDFs on any topic to organize notebooks, ask page-cited questions, and generate flashcards, quizzes, notes, and AI exams synced securely to your account.</p>

            <ul class="auth-highlights">
              <li><span class="auth-highlights__icon">${icon('notebook', 16)}</span><span>Personal notebooks, PDFs &amp; custom tags</span></li>
              <li><span class="auth-highlights__icon">${icon('layers', 16)}</span><span>Synced flashcards, quizzes &amp; study planner</span></li>
              <li><span class="auth-highlights__icon">${icon('sparkles', 16)}</span><span>AI Exam Studio with Gemini AI &amp; MINDORA AI</span></li>
            </ul>
          </div>

          <div class="auth-demo-card">
            <div class="auth-demo-card__copy">
              <p class="auth-demo-card__title">${icon('lock', 15)}<span>Private per-account workspace</span></p>
              <p class="muted small">Your notebooks, PDFs, chats, and exam reports are isolated to your signed-in account with Firebase Security Rules.</p>
            </div>
          </div>
        </aside>

        <div class="auth-card glass">
          <div class="auth-card__mobile-brand">
            <span class="auth-brand__mark auth-brand__mark--sm">${weissNotebookSymbol(30)}</span>
            <div>
              <p class="auth-brand__name">MINDORA AI</p>
              <p class="auth-brand__tag">Study &amp; Knowledge</p>
            </div>
          </div>

          <div class="auth-card__head">
            <h1 class="auth-card__title">${escapeHtml(title)}</h1>
            <p class="muted">${escapeHtml(subtitle)}</p>
          </div>

          <div class="auth-status" id="authStatus" role="status" aria-live="polite" hidden></div>

          ${formHTML}

          <div class="auth-card__foot">
            ${footerHTML}
          </div>
        </div>
      </div>
    </section>`;
}

function wirePasswordToggles(container) {
  container.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-toggle-pw]');
    if (!btn) return;
    const input = $(`#${btn.dataset.togglePw}`, container);
    if (!input) return;
    const nextShow = input.type === 'password';
    input.type = nextShow ? 'text' : 'password';
    btn.setAttribute('aria-pressed', String(nextShow));
    btn.setAttribute('aria-label', nextShow ? 'Hide password' : 'Show password');
    btn.innerHTML = icon(nextShow ? 'eyeOff' : 'eye', 18);
  });
}

function wireGoogleAuthButton(container, { rememberSelector = null } = {}) {
  container.addEventListener('click', async (event) => {
    const googleBtn = event.target.closest('[data-google-auth]');
    if (!googleBtn || googleBtn.disabled) return;

    const originalHtml = googleBtn.innerHTML;
    googleBtn.disabled = true;
    googleBtn.innerHTML = `<span class="btn--google__lead">${icon('retry', 16)}<span>Connecting to Google...</span></span>`;

    try {
      const rememberMe = rememberSelector ? Boolean($(rememberSelector, container)?.checked) : true;
      const user = await signInWithGoogle({ rememberMe });
      toast(`Welcome, ${user.fullName}`);
      location.hash = '#/overview';
    } catch (err) {
      const message = mapAuthError(err);
      showStatus(container, 'error', `${icon('alert', 17)}<span>${escapeHtml(message)}</span>`);
      toast(message, { type: 'error' });
      googleBtn.disabled = false;
      googleBtn.innerHTML = originalHtml;
    }
  });
}

function setFieldError(container, id, message) {
  const errEl = $(`#${id}`, container);
  if (!errEl) return;
  errEl.textContent = message;
  errEl.hidden = !message;
  const input = errEl.closest('.field')?.querySelector('input');
  if (input) input.setAttribute('aria-invalid', message ? 'true' : 'false');
}

function showStatus(container, tone, html) {
  const box = $('#authStatus', container);
  if (!box) return;
  box.className = `auth-status auth-status--${tone}`;
  box.innerHTML = html;
  box.hidden = false;
}

function hideStatus(container) {
  const box = $('#authStatus', container);
  if (box) box.hidden = true;
}

/* -------------------------------- Login Page ------------------------------- */
export const loginPage = {
  id: 'login',
  title: 'Sign in',
  skeleton: 'generic',
  isAuth: true,

  mount(container) {
    container.innerHTML = authShell({
      title: 'Welcome back',
      subtitle: 'Sign in to access your MINDORA AI study workspace.',
      formHTML: `
        <form class="form auth-form" id="loginForm" novalidate>
          <div class="field">
            <label for="loginEmail">Email address</label>
            <div class="input-icon">
              <span class="input-icon__lead">${icon('mail', 17)}</span>
              <input class="input" id="loginEmail" type="email" autocomplete="email" required placeholder="alex@university.edu" />
            </div>
            <p class="field__error" id="loginEmailErr" hidden></p>
          </div>

          <div class="field">
            <label for="loginPassword">Password</label>
            <div class="input-icon input-icon--both">
              <span class="input-icon__lead">${icon('lock', 17)}</span>
              <input class="input" id="loginPassword" type="password" autocomplete="current-password" required placeholder="Enter your password" />
              <button type="button" class="input-icon__btn" data-toggle-pw="loginPassword" aria-label="Show password" aria-pressed="false">${icon('eye', 18)}</button>
            </div>
            <p class="field__error" id="loginPasswordErr" hidden></p>
          </div>

          <div class="auth-row">
            <label class="auth-check">
              <input type="checkbox" id="loginRemember" checked />
              <span>Keep me signed in</span>
            </label>
            <a class="link-btn" href="#/forgot-password">Forgot password?</a>
          </div>

          <button type="submit" class="btn btn--primary btn--lg auth-submit" id="loginSubmit">
            <span>Sign in</span>
          </button>

          <div class="auth-divider"><span>or</span></div>

          <button type="button" class="btn btn--google" data-google-auth>
            <span class="btn--google__lead">${googleLogoSVG()}<span>Continue with Google</span></span>
          </button>
        </form>`,
      footerHTML: `<p class="muted small">New to MINDORA AI? <a class="link-btn" href="#/signup">Create an account</a></p>`,
    });

    wirePasswordToggles(container);
    wireGoogleAuthButton(container, { rememberSelector: '#loginRemember' });

    const emailEl = $('#loginEmail', container);
    const pwEl = $('#loginPassword', container);
    const submitBtn = $('#loginSubmit', container);
    emailEl.focus();

    emailEl.addEventListener('blur', () => {
      if (emailEl.value.trim()) setFieldError(container, 'loginEmailErr', validateEmail(emailEl.value));
    });

    $('#loginForm', container).addEventListener('submit', async (e) => {
      e.preventDefault();
      hideStatus(container);

      const emailErr = validateEmail(emailEl.value);
      const pwErr = validatePassword(pwEl.value, { strict: false });
      setFieldError(container, 'loginEmailErr', emailErr);
      setFieldError(container, 'loginPasswordErr', pwErr);
      if (emailErr || pwErr) {
        (emailErr ? emailEl : pwEl).focus();
        return;
      }

      const email = emailEl.value.trim();
      const password = pwEl.value;
      const rememberMe = $('#loginRemember', container).checked;

      submitBtn.disabled = true;
      submitBtn.innerHTML = `${icon('retry', 16)}<span>Signing in...</span>`;

      try {
        const user = await signInWithEmail({ email, password, rememberMe });
        pwEl.value = '';
        toast(`Welcome back, ${user.fullName}`);
        location.hash = '#/overview';
      } catch (err) {
        const message = mapAuthError(err);
        showStatus(container, 'error', `${icon('alert', 17)}<span>${escapeHtml(message)}</span>`);
        toast(message, { type: 'error' });
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<span>Sign in</span>';
      }
    });
  },
};

/* ------------------------------- Sign-up Page ------------------------------ */
export const signupPage = {
  id: 'signup',
  title: 'Create account',
  skeleton: 'generic',
  isAuth: true,

  mount(container) {
    container.innerHTML = authShell({
      title: 'Create your account',
      subtitle: 'Get your own private MINDORA AI workspace synced across sessions.',
      formHTML: `
        <form class="form auth-form" id="signupForm" novalidate>
          <div class="field">
            <label for="signupName">Full name</label>
            <div class="input-icon">
              <span class="input-icon__lead">${icon('user', 17)}</span>
              <input class="input" id="signupName" type="text" autocomplete="name" maxlength="80" required placeholder="Alex Morgan" />
            </div>
            <p class="field__error" id="signupNameErr" hidden></p>
          </div>

          <div class="field">
            <label for="signupEmail">Email address</label>
            <div class="input-icon">
              <span class="input-icon__lead">${icon('mail', 17)}</span>
              <input class="input" id="signupEmail" type="email" autocomplete="email" required placeholder="alex@university.edu" />
            </div>
            <p class="field__error" id="signupEmailErr" hidden></p>
          </div>

          <div class="field">
            <label for="signupPassword">Password</label>
            <div class="input-icon input-icon--both">
              <span class="input-icon__lead">${icon('lock', 17)}</span>
              <input class="input" id="signupPassword" type="password" autocomplete="new-password" required placeholder="8+ characters, 1 letter &amp; 1 number" />
              <button type="button" class="input-icon__btn" data-toggle-pw="signupPassword" aria-label="Show password" aria-pressed="false">${icon('eye', 18)}</button>
            </div>
            <ul class="pw-rules" id="pwRules" aria-live="polite">
              <li data-rule="minLength">8+ characters</li>
              <li data-rule="hasLetter">Includes a letter</li>
              <li data-rule="hasNumber">Includes a number</li>
            </ul>
            <p class="field__error" id="signupPasswordErr" hidden></p>
          </div>

          <div class="field">
            <label for="signupConfirm">Confirm password</label>
            <div class="input-icon input-icon--both">
              <span class="input-icon__lead">${icon('lock', 17)}</span>
              <input class="input" id="signupConfirm" type="password" autocomplete="new-password" required placeholder="Re-enter your password" />
              <button type="button" class="input-icon__btn" data-toggle-pw="signupConfirm" aria-label="Show confirm password" aria-pressed="false">${icon('eye', 18)}</button>
            </div>
            <p class="field__error" id="signupConfirmErr" hidden></p>
          </div>

          <div class="field">
            <label class="auth-check">
              <input type="checkbox" id="signupTerms" />
              <span>I agree to the <button type="button" class="link-btn auth-inline-link" id="openTermsBtn">Terms and Privacy Notice</button></span>
            </label>
            <p class="field__error" id="signupTermsErr" hidden></p>
          </div>

          <button type="submit" class="btn btn--primary btn--lg auth-submit" id="signupSubmit">
            <span>Create Account</span>
          </button>

          <div class="auth-divider"><span>or</span></div>

          <button type="button" class="btn btn--google" data-google-auth>
            <span class="btn--google__lead">${googleLogoSVG()}<span>Sign up with Google</span></span>
          </button>
        </form>`,
      footerHTML: `<p class="muted small">Already have an account? <a class="link-btn" href="#/login">Sign in</a></p>`,
    });

    wirePasswordToggles(container);
    wireGoogleAuthButton(container);

    const nameEl = $('#signupName', container);
    const emailEl = $('#signupEmail', container);
    const pwEl = $('#signupPassword', container);
    const confirmEl = $('#signupConfirm', container);
    const termsEl = $('#signupTerms', container);
    const submitBtn = $('#signupSubmit', container);
    nameEl.focus();

    pwEl.addEventListener('input', () => {
      const state = checkPasswordRules(pwEl.value);
      Object.entries(state).forEach(([key, ok]) => {
        $(`[data-rule="${key}"]`, container)?.classList.toggle('is-met', ok);
      });
    });

    $('#openTermsBtn', container).addEventListener('click', () => {
      openModal({
        title: 'MINDORA AI Terms & Privacy Notice',
        size: 'sm',
        body: `
          <p class="modal__text">Your MINDORA AI account is secured by Google Firebase Authentication.</p>
          <p class="muted small">Passwords are never stored directly by MINDORA AI. Your notebooks, PDF metadata, conversations, flashcards, quizzes, study tasks, and AI Exam Studio history are isolated strictly to your Firebase user ID.</p>`,
        footer: '<button type="button" class="btn btn--primary" data-close>Understood</button>',
      });
    });

    $('#signupForm', container).addEventListener('submit', async (e) => {
      e.preventDefault();
      hideStatus(container);

      const name = nameEl.value.trim();
      const email = emailEl.value.trim();
      const nameErr = !name ? 'Please enter your full name.' : name.length < 2 ? 'Name must be at least 2 characters.' : '';
      const emailErr = validateEmail(email);
      const pwErr = validatePassword(pwEl.value, { strict: true });
      const confirmErr = !confirmEl.value
        ? 'Please confirm your password.'
        : confirmEl.value !== pwEl.value
          ? 'Passwords do not match.'
          : '';
      const termsErr = termsEl.checked ? '' : 'Please accept the Terms and Privacy Notice to continue.';

      setFieldError(container, 'signupNameErr', nameErr);
      setFieldError(container, 'signupEmailErr', emailErr);
      setFieldError(container, 'signupPasswordErr', pwErr);
      setFieldError(container, 'signupConfirmErr', confirmErr);
      setFieldError(container, 'signupTermsErr', termsErr);

      if (nameErr || emailErr || pwErr || confirmErr || termsErr) {
        if (nameErr) nameEl.focus();
        else if (emailErr) emailEl.focus();
        else if (pwErr) pwEl.focus();
        else if (confirmErr) confirmEl.focus();
        else termsEl.focus();
        return;
      }

      const password = pwEl.value;
      submitBtn.disabled = true;
      submitBtn.innerHTML = `${icon('retry', 16)}<span>Creating account...</span>`;

      try {
        const { user, verificationSent } = await registerWithEmail({ fullName: name, email, password });
        pwEl.value = '';
        confirmEl.value = '';
        showStatus(
          container,
          'success',
          `${icon('checkCircle', 17)}<span><strong>Account created!</strong> ${verificationSent ? 'We sent a verification email to your inbox.' : 'Welcome to your personal workspace.'}</span>`,
        );
        toast(`Welcome, ${user.fullName}`);
        location.hash = '#/overview';
      } catch (err) {
        const message = mapAuthError(err);
        showStatus(container, 'error', `${icon('alert', 17)}<span>${escapeHtml(message)}</span>`);
        toast(message, { type: 'error' });
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<span>Create Account</span>';
      }
    });
  },
};

/* --------------------------- Forgot Password Page -------------------------- */
export const forgotPasswordPage = {
  id: 'forgot-password',
  title: 'Reset password',
  skeleton: 'generic',
  isAuth: true,

  mount(container) {
    container.innerHTML = authShell({
      title: 'Reset your password',
      subtitle: 'Enter your registered email address and we will send you a password reset link.',
      formHTML: `
        <form class="form auth-form" id="forgotForm" novalidate>
          <div class="field">
            <label for="forgotEmail">Email address</label>
            <div class="input-icon">
              <span class="input-icon__lead">${icon('mail', 17)}</span>
              <input class="input" id="forgotEmail" type="email" autocomplete="email" required placeholder="alex@university.edu" />
            </div>
            <p class="field__error" id="forgotEmailErr" hidden></p>
          </div>

          <button type="submit" class="btn btn--primary btn--lg auth-submit" id="forgotSubmit">
            <span>Send Reset Link</span>
          </button>
        </form>`,
      footerHTML: `
        <p class="muted small">
          Remembered your password? <a class="link-btn" href="#/login">Back to Sign in</a>
          &middot; <a class="link-btn" href="#/signup">Create account</a>
        </p>`,
    });

    const emailEl = $('#forgotEmail', container);
    const submitBtn = $('#forgotSubmit', container);
    emailEl.focus();

    $('#forgotForm', container).addEventListener('submit', async (e) => {
      e.preventDefault();
      hideStatus(container);

      const email = emailEl.value.trim();
      const emailErr = validateEmail(email);
      setFieldError(container, 'forgotEmailErr', emailErr);
      if (emailErr) {
        emailEl.focus();
        return;
      }

      submitBtn.disabled = true;
      submitBtn.innerHTML = `${icon('retry', 16)}<span>Sending reset link...</span>`;

      try {
        await sendPasswordReset(email);
        showStatus(
          container,
          'success',
          `${icon('checkCircle', 17)}<span>If an account exists for <strong>${escapeHtml(email)}</strong>, a password reset link has been sent to that email address. Check your spam folder if you don't see it.</span>`,
        );
        toast('Password reset email sent', { type: 'success' });
      } catch (err) {
        const message = mapAuthError(err);
        showStatus(container, 'error', `${icon('alert', 17)}<span>${escapeHtml(message)}</span>`);
        toast(message, { type: 'error' });
      } finally {
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<span>Send Reset Link</span>';
      }
    });
  },
};
