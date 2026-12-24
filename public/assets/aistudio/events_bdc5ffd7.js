// A tiny event bus so modules can talk without importing each other.
//   on('data:changed', fn)  -> returns an "unsubscribe" function
//   emit('data:changed')

const listeners = new Map();

export function on(name, fn) {
  if (!listeners.has(name)) listeners.set(name, new Set());
  listeners.get(name).add(fn);
  return () => listeners.get(name)?.delete(fn);
}

export function emit(name, payload) {
  listeners.get(name)?.forEach((fn) => fn(payload));
}

// Small shared UI state (not saved to storage).
export const ui = {
  searchQuery: '',
  focusUpload: false,
  startQuiz: null, // id of a quiz the Quiz Center should open right away
};
