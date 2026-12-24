// Turns an uploaded PDF into a saved quiz:
//   read the PDF -> find key terms -> write questions -> save them locally.
import { api } from './api.js';
import { getDocuments, updateDocument, saveGeneratedQuiz, logActivity } from '../data/store.js';

const running = new Set();

export const isAnalysing = (docId) => running.has(docId);

export async function analyzeDocument(doc, file, onProgress = () => {}) {
  if (running.has(doc.id)) throw new Error('This document is already being analysed.');
  running.add(doc.id);
  try {
    const result = await api.generateQuiz(doc, { file, onProgress });

    // Real page count and key terms come from the analysis.
    const current = getDocuments().find((d) => d.id === doc.id) ?? doc;
    const tags = [...new Set([...current.tags.filter((t) => t !== 'uploaded'), ...result.keyTerms.slice(0, 3)])].slice(0, 5);
    updateDocument(doc.id, { pages: result.pages ?? current.pages, tags });

    const quiz = {
      id: `gen-${doc.id}`,
      docId: doc.id,
      subject: doc.subject,
      title: doc.title.replace(/\.pdf$/i, ''),
      minutes: Math.max(2, Math.round(result.questions.length * 0.6)),
      questions: result.questions,
      generated: true,
      createdAt: Date.now(),
    };
    saveGeneratedQuiz(doc.id, quiz);
    logActivity('quiz', `Generated a quiz from ${doc.title}`);
    return quiz;
  } finally {
    running.delete(doc.id);
  }
}
