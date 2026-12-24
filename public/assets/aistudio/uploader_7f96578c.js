// Shared "add a PDF" flow used by the Library and the Sources panel:
// validate -> upload -> add to the library -> read the PDF -> write a quiz.
import { MAX_UPLOAD_MB } from '../config.js';
import { api, USE_DEMO } from './api.js';
import { analyzeDocument } from './analyze.js';
import { addDocument } from '../data/store.js';
import { registerLocalFile } from '../components/doc-viewer.js';

export function validateFile(file) {
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (!isPdf) return 'Only PDF files are supported.';
  if (file.size > MAX_UPLOAD_MB * 1024 * 1024) return `File is larger than ${MAX_UPLOAD_MB} MB.`;
  if (file.size === 0) return 'The file is empty.';
  return '';
}

/**
 * @param {File} file
 * @param {string} subject
 * @param {{ onStage?: (stage: 'uploading'|'analysing', percent: number) => void }} hooks
 * @returns {Promise<{ doc: object, quiz: object|null, note: string }>}  throws only if the upload itself fails
 */
export async function ingestFile(file, subject, { onStage = () => {} } = {}) {
  onStage('uploading', 0);
  const doc = await api.uploadDocument(file, { subject, onProgress: (p) => onStage('uploading', p) });
  if (USE_DEMO) registerLocalFile(doc.id, file);
  addDocument(doc);

  const job = analyzeDocument(doc, file, (fraction) => onStage('analysing', Math.round(fraction * 100)));
  onStage('analysing', 0);
  try {
    return { doc, quiz: await job, note: '' };
  } catch (err) {
    return { doc, quiz: null, note: err.message };
  }
}
