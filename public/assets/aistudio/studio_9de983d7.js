// ---------------------------------------------------------------------------
// Studio tools. Everything here is built from the real text of the selected
// PDFs using simple text analysis (key terms, definitions, key sentences).
// There is no AI model, so outputs are extractive: they reuse the PDF's own
// sentences instead of writing new ones.
// ---------------------------------------------------------------------------
import { analyzePages, generateQuizFromPages } from './quiz-generator.js';
import { addCards, getAllCards, saveGeneratedQuiz, logActivity } from '../data/store.js';

export const STUDIO_TOOLS = [
  { id: 'audio', label: 'Audio Overview', icon: 'audio', live: true },
  { id: 'slides', label: 'Slide Deck', icon: 'slides', live: true },
  { id: 'video', label: 'Video Overview', icon: 'video', live: false, why: 'A video overview needs generated narration and visuals, which takes an AI backend.' },
  { id: 'mindmap', label: 'Mind Map', icon: 'mindmap', live: true },
  { id: 'report', label: 'Reports', icon: 'file', live: true },
  { id: 'flashcards', label: 'Flashcards', icon: 'layers', live: true },
  { id: 'quiz', label: 'Quiz', icon: 'quiz', live: true },
  { id: 'infographic', label: 'Infographic', icon: 'chart', live: false, why: 'An infographic needs generated artwork and layout, which takes an AI backend.' },
  { id: 'table', label: 'Data Table', icon: 'table', live: true },
];

const capFirst = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const stripPdf = (t) => t.replace(/\.pdf$/i, '');
const sentenceCase = (t) => `${capFirst(t.trim())}${/[.!?]$/.test(t.trim()) ? '' : '.'}`;
const root = (w) => w.replace(/(ies|es|s)$/, '');

/** Combine the analysis of every selected PDF. */
function analyzeSources(entries) {
  const merged = { docs: entries.length, pages: 0, words: 0, keyTerms: new Map(), definitions: [], keySentences: [], together: new Map() };
  entries.forEach(({ doc, pages }) => {
    const a = analyzePages(pages);
    merged.pages += pages.length;
    merged.words += a.words;
    a.keyTerms.forEach(({ word, n }) => merged.keyTerms.set(word, (merged.keyTerms.get(word) ?? 0) + n));
    a.definitions.forEach((d) => merged.definitions.push({ ...d, doc: stripPdf(doc.title), subject: doc.subject }));
    a.keySentences.forEach((s) => merged.keySentences.push({ ...s, doc: stripPdf(doc.title) }));
    a.together.forEach((others, term) => {
      if (!merged.together.has(term)) merged.together.set(term, new Map());
      others.forEach((n, other) => merged.together.get(term).set(other, (merged.together.get(term).get(other) ?? 0) + n));
    });
  });
  merged.keyTerms = [...merged.keyTerms.entries()].sort((a, b) => b[1] - a[1]).map(([word, n]) => ({ word, n }));
  return merged;
}

function requireText(a) {
  if (a.words < 150) throw new Error('The selected PDFs have almost no readable text. Scanned PDFs need OCR first.');
}

const where = (d, multi) => (multi ? `${d.doc}, page ${d.page}` : `page ${d.page}`);

/* -------------------------------- Report ------------------------------- */
function buildReport(a, title) {
  requireText(a);
  const multi = a.docs > 1;
  const sections = [
    { heading: 'Overview', items: [`${a.docs} source${a.docs === 1 ? '' : 's'}, ${a.pages} pages, about ${a.words.toLocaleString('en-IN')} words.`] },
    { heading: 'Key terms', items: a.keyTerms.slice(0, 10).map((t) => `${capFirst(t.word)} (${t.n} mentions)`) },
  ];
  if (a.definitions.length) {
    sections.push({ heading: 'Definitions', items: a.definitions.slice(0, 12).map((d) => `${d.term}: ${d.description} (${where(d, multi)})`) });
  }
  if (a.keySentences.length) {
    sections.push({ heading: 'Key points', items: a.keySentences.slice(0, 12).map((s) => `${s.sentence} (${where(s, multi)})`) });
  }
  const markdown = [`# ${title}`, '', '_Study report made from your PDFs by text analysis (not AI-written)._', '', ...sections.flatMap((s) => [`## ${s.heading}`, ...s.items.map((i) => `- ${i}`), ''])].join('\n');
  return { title: `Report: ${title}`, payload: { title, sections, markdown } };
}

/* ------------------------------ Data table ----------------------------- */
function buildTable(a, title) {
  if (!a.definitions.length) throw new Error('No clear definitions were found in the selected PDFs.');
  const rows = a.definitions.slice(0, 40).map((d) => [d.term, sentenceCase(d.description), d.doc, String(d.page)]);
  return { title: `Table: ${title}`, payload: { columns: ['Term', 'Definition', 'Source', 'Page'], rows } };
}

/* -------------------------------- Mind map ----------------------------- */
function buildMindMap(a, title) {
  requireText(a);
  const top = a.keyTerms.slice(0, 6).map((t) => t.word);
  if (top.length < 3) throw new Error('Not enough repeated terms to draw a mind map.');
  const branches = top.map((word) => {
    const near = [...(a.together.get(word) ?? new Map()).entries()]
      .sort((x, y) => y[1] - x[1])
      .map(([w]) => w)
      .filter((w) => root(w) !== root(word)); // skip "relations" next to "relation"
    const unique = [...new Map(near.map((w) => [root(w), w])).values()];
    return { label: capFirst(word), children: unique.slice(0, 3).map(capFirst) };
  });
  return { title: `Mind map: ${title}`, payload: { center: title, branches } };
}

/* -------------------------------- Slides ------------------------------- */
function buildSlides(a, title) {
  requireText(a);
  const multi = a.docs > 1;
  const slides = [
    { title, bullets: [`${a.docs} source${a.docs === 1 ? '' : 's'}`, `${a.pages} pages`, 'Made from your PDFs by text analysis'] },
    { title: 'Key terms', bullets: a.keyTerms.slice(0, 6).map((t) => capFirst(t.word)) },
  ];
  a.definitions.slice(0, 4).forEach((d) => slides.push({ title: d.term, bullets: [sentenceCase(d.description), `Source: ${where(d, multi)}`] }));
  const points = a.keySentences.filter((s) => s.sentence.length <= 170).slice(0, 4);
  if (points.length) slides.push({ title: 'Key points', bullets: points.map((s) => s.sentence) });
  return { title: `Slides: ${title}`, payload: { slides } };
}

/* ------------------------------ Audio script --------------------------- */
function buildAudio(a, title) {
  requireText(a);
  const terms = a.keyTerms.slice(0, 5).map((t) => t.word);
  const script = [
    `Here is an audio overview of ${title}.`,
    `It covers ${a.pages} pages.`,
    `The most important terms are ${terms.slice(0, -1).join(', ')} and ${terms[terms.length - 1]}.`,
    ...a.definitions.slice(0, 3).map((d) => `${d.term}: ${d.description}.`),
    ...a.keySentences.slice(0, 3).map((s) => s.sentence),
    'That is the end of the overview.',
  ];
  return { title: `Audio: ${title}`, payload: { script } };
}

/* ------------------------------- Flashcards ---------------------------- */
function buildFlashcards(a, title) {
  if (!a.definitions.length) throw new Error('No clear definitions were found, so no flashcards could be made.');
  const existing = new Set(getAllCards().map((c) => c.front.toLowerCase()));
  const fresh = a.definitions
    .slice(0, 12)
    .map((d) => ({ subject: d.subject, front: `What is ${d.term.toLowerCase()}?`, back: sentenceCase(d.description) }))
    .filter((c) => !existing.has(c.front.toLowerCase()));
  if (!fresh.length) throw new Error('Flashcards for these terms already exist.');
  addCards(fresh);
  logActivity('flashcards', `Made ${fresh.length} flashcards from ${title}`);
  return { title: `Flashcards: ${title}`, payload: { count: fresh.length } };
}

/* --------------------------------- Quiz -------------------------------- */
function buildQuiz(entries, title) {
  let n = 0;
  const labels = new Map();
  const pages = [];
  entries.forEach(({ doc, pages: ps }) =>
    ps.forEach((p) => {
      n += 1;
      labels.set(n, entries.length > 1 ? `${stripPdf(doc.title)}, page ${p.page}` : `Page ${p.page}`);
      pages.push({ page: n, text: p.text });
    }),
  );
  const result = generateQuizFromPages(pages, { label: (p) => labels.get(p) });
  const key = entries.length === 1 ? entries[0].doc.id : `multi-${Date.now().toString(36)}`;
  const quiz = {
    id: `gen-${key}`,
    docId: key,
    subject: entries[0].doc.subject,
    title: entries.length === 1 ? title : `Mixed quiz: ${title}`,
    minutes: Math.max(2, Math.round(result.questions.length * 0.6)),
    questions: result.questions,
    generated: true,
    createdAt: Date.now(),
  };
  saveGeneratedQuiz(key, quiz);
  logActivity('quiz', `Generated a quiz from ${title}`);
  return { title: `Quiz: ${title}`, payload: { quizId: quiz.id, count: quiz.questions.length } };
}

/**
 * @param {string} type  one of STUDIO_TOOLS ids
 * @param {{ doc: object, pages: object[] }[]} entries  selected PDFs that have readable text
 * @returns {{ type, title, sourceCount, payload }}  (not saved yet)
 */
export function buildStudioItem(type, entries) {
  const title = entries.length === 1 ? stripPdf(entries[0].doc.title) : `${entries.length} sources`;
  if (type === 'quiz') return { type, sourceCount: entries.length, ...buildQuiz(entries, title) };
  const a = analyzeSources(entries);
  const builders = { report: buildReport, table: buildTable, mindmap: buildMindMap, slides: buildSlides, audio: buildAudio, flashcards: buildFlashcards };
  if (!builders[type]) throw new Error('That tool is not available in the browser demo.');
  return { type, sourceCount: entries.length, ...builders[type](a, title) };
}
