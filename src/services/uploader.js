// Shared "add a PDF" flow used by the Library and the Sources panel:
// validate -> add to the library -> read the PDF -> write a quiz.
import { MAX_UPLOAD_MB } from '../config.js';
import { normalizeTags } from '../utils/format.js';
import { api } from './api.js';
import { analyzeDocument } from './analyze.js';
import { getText } from './text-index.js';
import { addDocument, getDocuments, updateDocument } from '../data/store.js';
import { registerLocalFile } from '../components/doc-viewer.js';
import { getCurrentUid } from './auth.js';
import { uploadPdfToStorage, formatStorageError } from './firebase.js';

export function validateFile(file) {
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (!isPdf) return 'Only PDF files are supported.';
  if (file.size > MAX_UPLOAD_MB * 1024 * 1024) return `File is larger than ${MAX_UPLOAD_MB} MB.`;
  if (file.size === 0) return 'The file is empty.';
  return '';
}

/**
 * @param {File} file
 * @param {{ subject?: string|null, title?: string|null, tags?: string[], notebookId?: string|null, autoTopics?: boolean, generateQuiz?: boolean, sourceMeta?: object|null, onStage?: (stage: 'uploading'|'analysing'|'downloading', percent: number) => void }} options
 * @returns {Promise<{ doc: object, quiz: object|null, note: string, detectedTags: string[] }>}  throws only if the upload itself fails
 */
export async function ingestFile(file, options = {}) {
  const opts = typeof options === 'string' ? { subject: options } : options;
  const {
    subject = null,
    title = null,
    tags = [],
    notebookId = null,
    autoTopics = true,
    generateQuiz = true,
    sourceMeta = null,
    onStage = () => {},
  } = opts;
  const cleanTags = normalizeTags(tags);

  onStage('uploading', 0);
  const doc = await api.uploadDocument(file, {
    subject,
    title,
    tags: cleanTags,
    sourceMeta,
    onProgress: (p) => onStage('uploading', Math.round(p * 0.5)),
  });

  // Upload raw PDF to Firebase Storage under users/{uid}/documents/{docId}.pdf when signed in.
  let storageNotice = '';
  const currentUid = getCurrentUid();
  if (currentUid) {
    try {
      const uploaded = await uploadPdfToStorage(currentUid, doc.id, file, (pct) => {
        onStage('uploading', 50 + Math.round(pct * 0.5));
      });
      doc.storagePath = uploaded.storagePath;
      doc.downloadUrl = uploaded.downloadUrl;
      doc.contentType = uploaded.contentType;
      doc.source = doc.source === 'web' ? 'web' : 'storage';
    } catch (storageErr) {
      storageNotice = formatStorageError(storageErr);
      console.warn('Firebase Storage PDF upload skipped:', storageNotice);
    }
  }
  onStage('uploading', 100);

  registerLocalFile(doc.id, file);
  addDocument(doc, { notebookId });

  onStage('analysing', 0);

  if (!generateQuiz) {
    // AI-independent ingestion path: extract & persist PDF text directly for existing Library + RAG chat
    let note = '';
    let detectedTags = [];
    try {
      const { extractPdfText } = await import('./pdf-text.js');
      const { saveText } = await import('./text-index.js');
      const { numPages, pages } = await extractPdfText(file, (f) => onStage('analysing', Math.round(f * 100)));
      await saveText(doc.id, pages);
      updateDocument(doc.id, { pages: numPages });
      if (autoTopics && pages.length) {
        try {
          detectedTags = await api.detectTopics({ docTitle: doc.title, pages });
          if (detectedTags.length) {
            const latest = getDocuments().find((d) => d.id === doc.id) ?? doc;
            updateDocument(doc.id, {
              tags: normalizeTags([...(latest.tags || []), ...detectedTags], 8),
              suggestedTags: detectedTags,
            });
          }
        } catch {
          /* AI topic tagging is optional — import succeeds offline without Gemini or Ollama */
        }
      }
      const totalChars = pages.reduce((sum, p) => sum + String(p.text || '').trim().length, 0);
      if (totalChars < 40) {
        note = 'Scanned PDF saved. Open chat or run Make quiz with OCR enabled to extract text.';
      }
    } catch (err) {
      note = err?.message || 'PDF saved without text extraction.';
    }
    onStage('analysing', 100);
    const latest = getDocuments().find((d) => d.id === doc.id) ?? doc;
    const combinedNote = [note, storageNotice].filter(Boolean).join(' ');
    return { doc: latest, quiz: null, note: combinedNote, detectedTags };
  }

  const job = analyzeDocument(doc, file, (fraction) => onStage('analysing', Math.round(fraction * 100)), { autoTopics });
  try {
    const quiz = await job;
    const latest = getDocuments().find((d) => d.id === doc.id) ?? doc;
    return { doc: latest, quiz, note: storageNotice, detectedTags: latest.suggestedTags || [] };
  } catch (err) {
    // Never fail an upload if quiz/topic analysis hits an error; try lightweight topic detection if enabled
    let detectedTags = [];
    if (autoTopics) {
      try {
        const pages = (await getText(doc.id)) ?? [];
        detectedTags = await api.detectTopics({ docTitle: doc.title, pages });
        if (detectedTags.length) {
          const latest = getDocuments().find((d) => d.id === doc.id) ?? doc;
          updateDocument(doc.id, {
            tags: normalizeTags([...(latest.tags || []), ...detectedTags], 8),
            suggestedTags: detectedTags,
          });
        }
      } catch {
        /* ignore topic detection errors so upload always completes cleanly */
      }
    }
    const latest = getDocuments().find((d) => d.id === doc.id) ?? doc;
    const combinedNote = [err.message, storageNotice].filter(Boolean).join(' ');
    return { doc: latest, quiz: null, note: combinedNote, detectedTags };
  }
}
