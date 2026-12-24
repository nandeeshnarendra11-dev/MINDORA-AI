// ---------------------------------------------------------------------------
// Rule-based quiz generator. NO AI MODEL is involved.
//
// It reads the text of a PDF and builds multiple-choice questions from the
// document's own sentences:
//   1. "Which term is described as ...?"  from sentences like "X is a ..."
//   2. "Fill in the blank"                from sentences containing a key term
// Distractors (wrong options) are other key terms from the same document.
//
// Quality depends on how well the PDF is written. Questions should be
// reviewed before relying on them. A real AI backend can replace this later
// (see README: POST /api/documents/{id}/quiz).
// ---------------------------------------------------------------------------

const MAX_QUESTIONS = 8;
const MIN_QUESTIONS = 3;
const MAX_PER_PAGE = 2;

export const STOP_WORDS = new Set(
  `about above after again against also although always among another because been before being below between both cannot could does doing down during each either else every from further have having here however into itself just like made make many more most much must never only other over rather same should since some such than that their them then there these they this those through thus under until upon used uses using very were what when where whether which while will with within without would your you and are for not but can has had was its our out any all may one two per via etc figure table chapter section example following given called known based different particular several first second third`.split(
    /\s+/,
  ),
);

// A real definition reads "X is <a noun phrase>". These openers mean it is a clause instead.
const BAD_DESCRIPTION_START = /^(?:in|on|at|by|for|to|of|as|if|when|that|than|not|also|only|with|from|used|usually|often|always|never|because|since|so|then|how|why|what|whether)\b/i;

const PRONOUNS = new Set(['this', 'that', 'these', 'those', 'it', 'they', 'there', 'which', 'what', 'here', 'we', 'you', 'he', 'she', 'one', 'some', 'each', 'both']);

const DEFINITION = /^(?:(?:an?|the)\s+)?([A-Za-z][A-Za-z0-9/\- ]{2,40}?)\s+(?:is|are|refers to|is defined as|is called|means|can be defined as)\s+(.{25,})$/i;

const capFirst = (text) => text.charAt(0).toUpperCase() + text.slice(1);

function shuffle(list) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export const wordsOf = (text) => (text.match(/[A-Za-z][A-Za-z-]{3,}/g) ?? []).map((w) => w.toLowerCase());

export function cleanText(text) {
  return text
    .replace(/-\n\s*/g, '') // join words hyphenated at line ends
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function isGoodSentence(s) {
  if (s.length < 50 || s.length > 230) return false;
  if (!/^[A-Z]/.test(s) || !/[.]$/.test(s)) return false;
  if (/https?:|www\.|@|©/.test(s)) return false;
  const letters = (s.match(/[A-Za-z]/g) ?? []).length;
  if (letters / s.length < 0.75) return false;
  if ((s.match(/\d/g) ?? []).length > 4) return false;
  return s.split(' ').length >= 8;
}

export function extractSentences(pages) {
  const out = [];
  for (const { page, text } of pages) {
    cleanText(text)
      .split(/(?<=[.!?])\s+(?=[A-Z])/)
      .map((s) => s.trim())
      .filter(isGoodSentence)
      .forEach((sentence) => out.push({ page, sentence }));
  }
  return out;
}

export function rankKeyTerms(pages) {
  const counts = new Map();
  pages.forEach(({ text }) => wordsOf(cleanText(text)).forEach((w) => {
    if (w.length >= 5 && !STOP_WORDS.has(w)) counts.set(w, (counts.get(w) ?? 0) + 1);
  }));
  return [...counts.entries()]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1])
    .map(([word, n]) => ({ word, n }));
}

export function parseDefinition(sentence) {
  const match = sentence.match(DEFINITION);
  if (!match) return null;
  const subject = match[1].trim().replace(/^(an?|the)\s+/i, '');
  const description = match[2].replace(/\.$/, '').trim();
  const subjectWords = subject.toLowerCase().split(/\s+/);
  if (subjectWords.length > 4 || subjectWords.some((w) => PRONOUNS.has(w))) return null;
  if (subjectWords.every((w) => STOP_WORDS.has(w))) return null;
  if (description.toLowerCase().includes(subject.toLowerCase())) return null; // would give the answer away
  if (BAD_DESCRIPTION_START.test(description)) return null;
  if (description.length > 170) return null;
  return { subject: capFirst(subject), description };
}

// Rough singular form, so "relation" and "relations" count as the same word.
const stem = (text) => text.toLowerCase().replace(/(ies|es|s)$/, '');

// A wrong option must not be a fragment of the right one (or the other way round).
function tooSimilar(a, b) {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return stem(x) === stem(y) || x.includes(y) || y.includes(x);
}

function buildOptions(correct, distractors) {
  const picked = [];
  for (const d of distractors) {
    if (tooSimilar(d, correct) || picked.some((p) => tooSimilar(p, d))) continue;
    picked.push(d);
    if (picked.length === 3) break;
  }
  if (picked.length < 3) return null;
  const options = shuffle([correct, ...picked]);
  return { options, answer: options.indexOf(correct) };
}

/**
 * @param {{ page: number, text: string }[]} pages
 * @returns {{ questions: object[], keyTerms: string[], words: number }}
 */
export function generateQuizFromPages(pages, { label = (p) => `Page ${p}` } = {}) {
  const words = pages.reduce((sum, p) => sum + wordsOf(p.text).length, 0);
  if (words < 150) {
    throw new Error('This PDF has almost no readable text. Scanned PDFs need OCR first.');
  }

  const keyTerms = rankKeyTerms(pages);
  const keyWords = keyTerms.map((t) => t.word);
  const rank = new Map(keyWords.map((w, i) => [w, i]));
  const sentences = extractSentences(pages);

  const definitions = sentences
    .map((s) => ({ ...s, def: parseDefinition(s.sentence) }))
    .filter((s) => s.def);
  const subjectPool = [...new Set(definitions.map((d) => d.def.subject))];

  // Score every sentence, best first.
  const candidates = sentences
    .map((item) => {
      const present = wordsOf(item.sentence).filter((w) => rank.has(w));
      const def = parseDefinition(item.sentence);
      const len = item.sentence.length;
      const score = Math.min(present.length, 4) + (def ? 3 : 0) + (len >= 70 && len <= 160 ? 1 : 0);
      return { ...item, def, present, score };
    })
    .filter((c) => c.present.length > 0 || c.def)
    .sort((a, b) => b.score - a.score);

  const perPage = new Map();
  const usedStarts = new Set();
  const usedTargets = new Set();
  const questions = [];

  for (const c of candidates) {
    if (questions.length >= MAX_QUESTIONS) break;
    if ((perPage.get(c.page) ?? 0) >= MAX_PER_PAGE) continue;
    const start = c.sentence.slice(0, 40).toLowerCase();
    if (usedStarts.has(start)) continue;

    let built = null;

    if (c.def) {
      const distractors = [
        ...shuffle(subjectPool.filter((s) => s.toLowerCase() !== c.def.subject.toLowerCase())),
        ...shuffle(keyWords.slice(0, 20).map(capFirst)),
      ];
      const opts = buildOptions(c.def.subject, distractors);
      if (opts) {
        built = {
          question: `Which term is described as "${c.def.description}"?`,
          ...opts,
        };
      }
    }

    if (!built && c.present.length) {
      // Blank out the most important key term that is not already used as an answer.
      const sentenceStems = new Set(wordsOf(c.sentence).map(stem));
      const targets = [...new Set(c.present)].sort((a, b) => rank.get(a) - rank.get(b));
      for (const target of targets) {
        if (usedTargets.has(stem(target))) continue;
        const pattern = new RegExp(`\\b${target}\\b`, 'i');
        const blanked = c.sentence.replace(pattern, '_____');
        // Skip blanks at the start, or after "a"/"an" (the article would give the answer away).
        if (blanked === c.sentence || /^_____/.test(blanked) || /\b(?:a|an)\s+_____/i.test(blanked)) continue;
        const distractors = keyWords
          .filter((w) => !sentenceStems.has(stem(w)) && Math.abs(w.length - target.length) <= 4)
          .slice(0, 14);
        const opts = buildOptions(capFirst(target), shuffle(distractors).map(capFirst));
        if (opts) {
          built = { question: `Fill in the blank: ${blanked}`, ...opts };
          usedTargets.add(stem(target));
          break;
        }
      }
    }

    if (!built) continue;
    usedStarts.add(start);
    perPage.set(c.page, (perPage.get(c.page) ?? 0) + 1);
    questions.push({ ...built, explain: `${label(c.page)}: "${c.sentence}"`, page: c.page });
  }

  if (questions.length < MIN_QUESTIONS) {
    throw new Error('Not enough clear sentences to build a quiz. Try a PDF with more full-sentence text.');
  }

  return {
    questions: questions.sort((a, b) => a.page - b.page),
    keyTerms: keyTerms.slice(0, 6).map((t) => t.word),
    words,
  };
}

/**
 * Reads a PDF's pages and returns what the Studio tools need:
 * key terms, "X is ..." definitions, the best sentence per page, and which key
 * terms appear together (for the mind map).
 */
export function analyzePages(pages) {
  const words = pages.reduce((sum, p) => sum + wordsOf(p.text).length, 0);
  const keyTerms = rankKeyTerms(pages);
  const rank = new Map(keyTerms.map((t, i) => [t.word, i]));
  const sentences = extractSentences(pages);

  const definitions = [];
  const seenTerms = new Set();
  const scored = sentences.map((item) => {
    const present = [...new Set(wordsOf(item.sentence).filter((w) => rank.has(w)))];
    const def = parseDefinition(item.sentence);
    if (def && !seenTerms.has(def.subject.toLowerCase())) {
      seenTerms.add(def.subject.toLowerCase());
      definitions.push({ term: def.subject, description: def.description, page: item.page, sentence: item.sentence });
    }
    const len = item.sentence.length;
    return { ...item, present, score: Math.min(present.length, 4) + (def ? 3 : 0) + (len >= 70 && len <= 160 ? 1 : 0) };
  });

  const bestPerPage = new Map();
  scored.forEach((s) => {
    const current = bestPerPage.get(s.page);
    if (s.score >= 2 && (!current || s.score > current.score)) bestPerPage.set(s.page, s);
  });
  const keySentences = [...bestPerPage.values()].sort((a, b) => a.page - b.page);

  const together = new Map();
  scored.forEach(({ present }) => {
    present.forEach((a) => present.forEach((b) => {
      if (a === b) return;
      if (!together.has(a)) together.set(a, new Map());
      together.get(a).set(b, (together.get(a).get(b) ?? 0) + 1);
    }));
  });

  return { words, keyTerms, definitions, keySentences, together };
}
