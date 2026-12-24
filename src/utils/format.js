import { escapeHtml } from './dom.js';

const LEGACY_TOPIC_LABELS = {
  dbms: 'DBMS',
  micro: 'Microcontrollers',
  algo: 'Algorithms',
  bio: 'Biology',
};

const DAY = 86400000;

// Dates are saved as "YYYY-MM-DD" strings in the user's local time zone.
export function toISODate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseISODate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export const todayISO = () => toISODate(new Date());

export function daysFromToday(n) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + n);
  return toISODate(d);
}

// Whole days between today and the given date (negative = in the past).
export function diffInDays(iso) {
  return Math.round((parseISODate(iso) - parseISODate(todayISO())) / DAY);
}

export function formatShortDate(iso) {
  return parseISODate(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export function formatDue(iso, { done = false } = {}) {
  if (done) return formatShortDate(iso);
  const n = diffInDays(iso);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n === -1) return 'Yesterday';
  if (n < 0) return `${-n} days overdue`;
  if (n < 7) return parseISODate(iso).toLocaleDateString('en-IN', { weekday: 'long' });
  return formatShortDate(iso);
}

export function timeAgo(timestamp) {
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return 'Just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  return new Date(timestamp).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export function formatBytes(bytes) {
  if (typeof bytes !== 'number') return '-';
  const units = ['B', 'KB', 'MB', 'GB'];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${i === 0 || n >= 10 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

export function greeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

export function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'S';
  return (parts[0][0] + (parts[1]?.[0] ?? parts[0][1] ?? '')).toUpperCase();
}

export const subjectName = (id) => {
  if (!id) return '';
  const clean = String(id).trim();
  return LEGACY_TOPIC_LABELS[clean.toLowerCase()] ?? clean;
};

export const subjectChip = (id) => {
  const name = subjectName(id);
  if (!name) return '';
  const key = String(id).trim().toLowerCase();
  const cls = key in LEGACY_TOPIC_LABELS ? `chip subj subj-${escapeHtml(key)}` : 'chip';
  return `<span class="${cls}">${escapeHtml(name)}</span>`;
};

export function normalizeTags(input, limit = 8) {
  const rawList = Array.isArray(input) ? input : String(input || '').split(/[,\n]/);
  const seen = new Set();
  const out = [];
  for (const raw of rawList) {
    const clean = String(raw || '')
      .trim()
      .replace(/^#+/, '')
      .toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean.slice(0, 32));
    if (out.length >= limit) break;
  }
  return out;
}

export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
