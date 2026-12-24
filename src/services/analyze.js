// Turns an uploaded PDF into a saved quiz and flashcard deck:
//   read the PDF -> call server-side Gemini quiz & flashcard generators -> save locally.
import { api } from './api.js';
import { getText } from './text-index.js';
import { normalizeTags } from '../utils/format.js';
import { getDocuments, getAllCards, addCards, updateDocument, saveGeneratedQuiz, logActivity } from '../data/store.js';

const running = new Set();

export const isAnalysing = (docId) => running.has(docId);

export async function analyzeDocument(doc, file, onProgress = () => {}, { autoTopics = true, generateCards = true } = {}) {
  if (running.has(doc.id)) throw new Error('This document is already being analysed.');
  running.add(doc.id);
  try {
    const result = await api.generateQuiz(doc, { file, onProgress });
    const cleanTitle = doc.title.replace(/\.pdf$/i, '').trim() || 'Uploaded PDF';

    const current = getDocuments().find((d) => d.id === doc.id) ?? doc;
    const detected = autoTopics ? normalizeTags(result.keyTerms, 5) : [];
    const mergedTags = normalizeTags([...(current.tags || []).filter((t) => t !== 'uploaded'), ...detected], 8);
    updateDocument(doc.id, {
      pages: result.pages ?? current.pages,
      tags: mergedTags,
      suggestedTags: detected.length ? detected : current.suggestedTags || [],
    });

    const quiz = {
      id: `gen-${doc.id}`,
      docId: doc.id,
      subject: doc.subject ?? cleanTitle,
      title: cleanTitle,
      minutes: Math.max(2, Math.round(result.questions.length * 0.6)),
      questions: result.questions,
      generated: true,
      createdAt: Date.now(),
    };
    saveGeneratedQuiz(doc.id, quiz);
    logActivity('quiz', `Generated a quiz from ${doc.title}`);

    if (generateCards) {
      try {
        const pages = (await getText(doc.id)) ?? [];
        if (pages.length) {
          const cardRes = await api.generateStudio({
            type: 'flashcards',
            title: cleanTitle,
            entries: [{ title: doc.title, tags: mergedTags, pages }],
          });
          const existing = new Set(getAllCards().map((c) => c.front.toLowerCase()));
          const fresh = (Array.isArray(cardRes.cards) ? cardRes.cards : [])
            .map((c) => ({
              subject: cleanTitle,
              docId: doc.id,
              front: String(c.front || '').trim(),
              back: String(c.back || '').trim(),
            }))
            .filter((c) => c.front && c.back && !existing.has(c.front.toLowerCase()));
          if (fresh.length) {
            addCards(fresh);
            logActivity('flashcards', `Generated ${fresh.length} flashcards from ${doc.title}`);
          }
        }
      } catch {
        /* non-fatal: user can also generate flashcards anytime from the Flashcards page */
      }
    }

    return quiz;
  } finally {
    running.delete(doc.id);
  }
}
