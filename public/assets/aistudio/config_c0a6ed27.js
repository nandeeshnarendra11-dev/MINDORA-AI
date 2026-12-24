// Shared constants used across the app.

export const APP_NAME = 'WEISS OS';

export const NAV_ITEMS = [
  { id: 'overview', label: 'Overview', icon: 'dashboard' },
  { id: 'library', label: 'Knowledge Library', icon: 'library' },
  { id: 'assistant', label: 'AI Study Assistant', icon: 'sparkles' },
  { id: 'flashcards', label: 'Flashcards', icon: 'layers' },
  { id: 'planner', label: 'Study Planner', icon: 'calendar' },
  { id: 'quizzes', label: 'Quiz Center', icon: 'quiz' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
];

// Subject ids are used in CSS classes (.subj-dbms) and in saved data.
export const SUBJECTS = [
  { id: 'dbms', name: 'DBMS' },
  { id: 'micro', name: 'Microcontrollers' },
  { id: 'algo', name: 'Algorithms' },
  { id: 'bio', name: 'Biology' },
];

export const PRIORITIES = [
  { id: 'high', name: 'High' },
  { id: 'medium', name: 'Medium' },
  { id: 'low', name: 'Low' },
];

export const MAX_UPLOAD_MB = 25;
