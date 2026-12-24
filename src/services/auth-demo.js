// ---------------------------------------------------------------------------
// Compatibility shim: demo authentication has been replaced by real Firebase
// Authentication in ./auth.js. Only pure form validation helpers remain here.
// ---------------------------------------------------------------------------
export { validateEmail, validatePassword, checkPasswordRules } from './auth.js';
