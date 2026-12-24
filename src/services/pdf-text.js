// Reads the text of a PDF inside the browser using pdf.js.
// pdf.js is loaded lazily, so it is only downloaded when you analyse a PDF.

const MAX_PAGES = 150; // keeps very large files from freezing the tab

/**
 * @param {File} file
 * @param {(fraction: number) => void} onProgress  0..1
 * @returns {Promise<{ numPages: number, pages: { page: number, text: string }[] }>}
 */
export async function extractPdfText(file, onProgress = () => {}) {
  const pdfjs = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;

  let pdf;
  try {
    pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  } catch (err) {
    if (err?.name === 'PasswordException') throw new Error('This PDF is password protected.');
    throw new Error('This file could not be read as a PDF.');
  }

  const last = Math.min(pdf.numPages, MAX_PAGES);
  const pages = [];
  try {
    for (let n = 1; n <= last; n += 1) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      const text = content.items.map((item) => item.str + (item.hasEOL ? '\n' : ' ')).join('');
      pages.push({ page: n, text });
      onProgress(n / last);
    }
    return { numPages: pdf.numPages, pages };
  } finally {
    await pdf.destroy?.();
  }
}

/**
 * Renders specific PDF page numbers to JPEG data URLs for OCR transcription.
 * @param {File} file
 * @param {number[]} pageNumbers
 * @param {(fraction: number) => void} onProgress
 * @returns {Promise<{ page: number, imageBase64: string }[]>}
 */
export async function renderPdfPagesForOcr(file, pageNumbers, onProgress = () => {}) {
  if (!pageNumbers.length) return [];
  const pdfjs = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;

  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const rendered = [];
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');

  try {
    for (let i = 0; i < pageNumbers.length; i += 1) {
      const pageNum = pageNumbers[i];
      if (pageNum < 1 || pageNum > pdf.numPages) continue;
      const page = await pdf.getPage(pageNum);
      const baseViewport = page.getViewport({ scale: 1 });
      const targetScale = Math.min(2.0, Math.max(1.25, 1450 / Math.max(1, baseViewport.width)));
      const viewport = page.getViewport({ scale: targetScale });

      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvasContext: ctx, viewport }).promise;
      rendered.push({
        page: pageNum,
        imageBase64: canvas.toDataURL('image/jpeg', 0.85),
      });
      onProgress((i + 1) / pageNumbers.length);
    }
    return rendered;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    await pdf.destroy?.();
  }
}

