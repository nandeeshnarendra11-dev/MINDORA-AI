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
  for (let n = 1; n <= last; n += 1) {
    const page = await pdf.getPage(n);
    const content = await page.getTextContent();
    const text = content.items.map((item) => item.str + (item.hasEOL ? '\n' : ' ')).join('');
    pages.push({ page: n, text });
    onProgress(n / last);
  }
  return { numPages: pdf.numPages, pages };
}
