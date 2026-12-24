"""WEISS PDF Engine - Selectable text extraction, layout/heading detection, tables, OCR fallback, and chunking."""

from __future__ import annotations

import base64
import io
from typing import Any

from ..config import WeissConfig
from ..ocr.engine import OcrNotConfiguredError, WeissOcrEngine


class PdfProcessingError(RuntimeError):
    """Raised when a PDF cannot be opened or decoded."""


def chunk_text(
    text: str,
    *,
    chunk_size: int = 750,
    overlap: int = 120,
) -> list[str]:
    clean = " ".join(text.split())
    if not clean:
        return []
    if len(clean) <= chunk_size:
        return [clean]

    chunks: list[str] = []
    start = 0
    while start < len(clean):
        end = min(len(clean), start + chunk_size)
        if end < len(clean):
            # Prefer ending near a sentence or word boundary
            boundary = max(clean.rfind(". ", start + chunk_size // 2, end), clean.rfind(" ", start + chunk_size // 2, end))
            if boundary > start:
                end = boundary + 1
        piece = clean[start:end].strip()
        if piece:
            chunks.append(piece)
        if end >= len(clean):
            break
        start = max(end - overlap, start + 1)
    return chunks


class WeissPdfEngine:
    def __init__(self, cfg: WeissConfig, ocr_engine: WeissOcrEngine):
        self.cfg = cfg
        self.ocr = ocr_engine

    def status(self) -> dict[str, Any]:
        has_fitz = False
        has_plumber = False
        try:
            import fitz  # noqa: F401

            has_fitz = True
        except ImportError:
            pass
        try:
            import pdfplumber  # noqa: F401

            has_plumber = True
        except ImportError:
            pass
        return {
            "available": has_fitz,
            "selectableParser": "PyMuPDF" if has_fitz else "not_installed",
            "tableExtractor": "pdfplumber" if has_plumber else "optional_not_installed",
            "maxPages": self.cfg.max_pdf_pages,
            "ocrFallbackReady": self.ocr.printed_status()["available"],
        }

    def process_pdf_bytes(
        self,
        pdf_bytes: bytes,
        *,
        doc_id: str,
        doc_title: str,
        use_ocr_for_scanned: bool = True,
        handwritten: bool = False,
    ) -> dict[str, Any]:
        try:
            import fitz
        except ImportError as exc:
            raise PdfProcessingError("PyMuPDF (pymupdf) is not installed in the WEISS AI Python environment.") from exc

        if not pdf_bytes:
            raise PdfProcessingError("Uploaded PDF payload is empty.")

        try:
            doc = fitz.open(stream=pdf_bytes, filetype="pdf")
        except Exception as exc:
            raise PdfProcessingError(f"Could not open PDF document: {exc}") from exc

        if doc.is_encrypted:
            doc.close()
            raise PdfProcessingError("This PDF is password protected.")

        total_pages = doc.page_count
        limit = min(total_pages, self.cfg.max_pdf_pages)
        tables_by_page = self._extract_tables(pdf_bytes, limit)

        pages_out: list[dict[str, Any]] = []
        chunks_out: list[dict[str, Any]] = []
        ocr_pages = 0
        warnings: list[str] = []

        if total_pages > self.cfg.max_pdf_pages:
            warnings.append(f"PDF has {total_pages} pages; processed the first {self.cfg.max_pdf_pages} pages.")

        try:
            for idx in range(limit):
                page_num = idx + 1
                page = doc.load_page(idx)
                headings, paragraphs, selectable_text = self._extract_page_structure(page)
                method = "selectable_text"
                ocr_lines: list[dict[str, Any]] = []

                has_images = False
                try:
                    imgs = page.get_images()
                    has_images = isinstance(imgs, (list, tuple)) and len(imgs) > 0
                except Exception:
                    has_images = False

                clean_len = len(selectable_text.strip())
                needs_ocr = use_ocr_for_scanned and (
                    clean_len < self.cfg.scanned_page_char_threshold
                    or (has_images and clean_len < 220)
                )

                if needs_ocr:
                    try:
                        pix = page.get_pixmap(dpi=240)
                        img_bytes = pix.tobytes("png")
                        ocr_res = None
                        used_handwritten = handwritten
                        if handwritten:
                            try:
                                ocr_res = self.ocr.extract_handwritten(image_bytes=img_bytes, page_number=page_num)
                            except OcrNotConfiguredError as hw_err:
                                if self.ocr.printed_status().get("available"):
                                    warnings.append(f"Page {page_num}: {hw_err} Falling back to PaddleOCR.")
                                    ocr_res = self.ocr.extract_printed(image_bytes=img_bytes, page_number=page_num)
                                    used_handwritten = False
                                else:
                                    raise
                        else:
                            try:
                                ocr_res = self.ocr.extract_printed(image_bytes=img_bytes, page_number=page_num)
                            except OcrNotConfiguredError:
                                if self.ocr.handwritten_status().get("available"):
                                    ocr_res = self.ocr.extract_handwritten(image_bytes=img_bytes, page_number=page_num)
                                    used_handwritten = True
                                else:
                                    raise
                            if len((ocr_res.get("text") or "").strip()) < 20 and self.ocr.handwritten_status().get("available"):
                                hw_res = self.ocr.extract_handwritten(image_bytes=img_bytes, page_number=page_num)
                                if len((hw_res.get("text") or "").strip()) > len((ocr_res.get("text") or "").strip()):
                                    ocr_res = hw_res
                                    used_handwritten = True

                        ocr_text = (ocr_res.get("text", "") if ocr_res else "").strip()
                        if ocr_text and (len(ocr_text) > clean_len or clean_len < self.cfg.scanned_page_char_threshold):
                            selectable_text = ocr_text
                            paragraphs = [p.strip() for p in ocr_text.split("\n") if p.strip()]
                            ocr_lines = ocr_res.get("lines", [])
                            method = "ocr_handwritten" if used_handwritten else "ocr_printed"
                            ocr_pages += 1
                    except OcrNotConfiguredError as ocr_err:
                        warnings.append(f"Page {page_num}: {ocr_err}")
                    except Exception as ocr_exc:
                        warnings.append(f"Page {page_num} OCR skipped: {ocr_exc}")

                page_tables = tables_by_page.get(page_num, [])
                pages_out.append(
                    {
                        "page": page_num,
                        "text": selectable_text,
                        "headings": headings,
                        "paragraphs": paragraphs,
                        "tables": page_tables,
                        "extractionMethod": method,
                        "ocrLines": ocr_lines,
                    }
                )

                active_heading = headings[0] if headings else ""
                for chunk_idx, chunk in enumerate(
                    chunk_text(selectable_text, chunk_size=self.cfg.chunk_size, overlap=self.cfg.chunk_overlap)
                ):
                    chunks_out.append(
                        {
                            "chunkId": f"{doc_id}:p{page_num}:c{chunk_idx}",
                            "docId": doc_id,
                            "docTitle": doc_title,
                            "page": page_num,
                            "heading": active_heading,
                            "text": chunk,
                        }
                    )
        finally:
            doc.close()

        return {
            "docId": doc_id,
            "docTitle": doc_title,
            "numPages": total_pages,
            "processedPages": limit,
            "ocrPages": ocr_pages,
            "pages": pages_out,
            "chunks": chunks_out,
            "warnings": warnings,
        }

    def process_base64_pdf(
        self,
        pdf_base64: str,
        *,
        doc_id: str,
        doc_title: str,
        use_ocr_for_scanned: bool = True,
        handwritten: bool = False,
    ) -> dict[str, Any]:
        raw = pdf_base64.split(",", 1)[-1]
        pdf_bytes = base64.b64decode(raw)
        return self.process_pdf_bytes(
            pdf_bytes,
            doc_id=doc_id,
            doc_title=doc_title,
            use_ocr_for_scanned=use_ocr_for_scanned,
            handwritten=handwritten,
        )

    @staticmethod
    def _extract_page_structure(page) -> tuple[list[str], list[str], str]:
        """Extract headings, paragraphs, and full text preserving layout order."""
        data = page.get_text("dict")
        sizes: list[float] = []
        spans_info: list[tuple[float, bool, str]] = []

        for block in data.get("blocks", []):
            if block.get("type") != 0:
                continue
            block_texts: list[str] = []
            max_size = 0.0
            has_bold = False
            for line in block.get("lines", []):
                line_parts: list[str] = []
                for span in line.get("spans", []):
                    txt = str(span.get("text", ""))
                    if not txt.strip():
                        continue
                    sz = float(span.get("size", 11.0))
                    flags = int(span.get("flags", 0))
                    sizes.append(sz)
                    max_size = max(max_size, sz)
                    if flags & 16:  # bold bit in PyMuPDF
                        has_bold = True
                    line_parts.append(txt)
                if line_parts:
                    block_texts.append(" ".join(line_parts).strip())
            paragraph = " ".join(block_texts).strip()
            if paragraph:
                spans_info.append((max_size, has_bold, paragraph))

        median_size = sorted(sizes)[len(sizes) // 2] if sizes else 11.0
        headings: list[str] = []
        paragraphs: list[str] = []
        for sz, is_bold, para in spans_info:
            if len(para) <= 120 and (sz >= median_size * 1.18 or (is_bold and sz >= median_size)):
                headings.append(para)
            else:
                paragraphs.append(para)

        full_text = "\n\n".join(para for _, _, para in spans_info)
        return headings, paragraphs, full_text

    @staticmethod
    def _extract_tables(pdf_bytes: bytes, max_pages: int) -> dict[int, list[list[list[str]]]]:
        try:
            import pdfplumber
        except ImportError:
            return {}

        tables_map: dict[int, list[list[list[str]]]] = {}
        try:
            with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
                for idx in range(min(len(pdf.pages), max_pages)):
                    extracted = pdf.pages[idx].extract_tables() or []
                    cleaned_tables = []
                    for tbl in extracted:
                        rows = [[str(cell or "").strip() for cell in row] for row in tbl if row]
                        if rows:
                            cleaned_tables.append(rows)
                    if cleaned_tables:
                        tables_map[idx + 1] = cleaned_tables
        except Exception:
            return {}
        return tables_map
