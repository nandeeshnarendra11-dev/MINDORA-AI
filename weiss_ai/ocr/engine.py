"""WEISS OCR Engine - Separate printed (PaddleOCR) and handwritten (TrOCR) capabilities."""

from __future__ import annotations

import base64
import io
import os
import shutil
import subprocess
import tempfile
from typing import TYPE_CHECKING, Any

from ..config import WeissConfig, inspect_handwritten_checkpoint

if TYPE_CHECKING:
    from PIL import Image


class OcrNotConfiguredError(RuntimeError):
    """Raised when an OCR capability is requested before dependencies/models are ready."""


_VISION_MODEL_HINTS = ("vl", "vision", "llava", "minicpm-v", "moondream", "bakllava", "gemma3", "pixtral", "qwen2.5vl", "qwen3-vl")


class WeissOcrEngine:
    def __init__(self, cfg: WeissConfig):
        self.cfg = cfg
        self._paddle = None
        self._rapidocr = None
        self._easyocr = None
        self._trocr_processor = None
        self._trocr_model = None
        self._latex_ocr = None
        self._cached_vision_model: str | None = None
        self._vision_checked = False

    def _find_ollama_vision_model(self) -> str | None:
        env_model = os.getenv("WEISS_VISION_MODEL", "").strip()
        if env_model:
            return env_model
        if self._vision_checked:
            return self._cached_vision_model
        self._vision_checked = True
        if self.cfg.llm_backend != "ollama":
            return None
        try:
            import httpx

            resp = httpx.get(f"{self.cfg.ollama_url}/api/tags", timeout=1.5)
            if resp.status_code != 200:
                return None
            models = [str(m.get("name", "")) for m in resp.json().get("models", [])]
            for name in models:
                low = name.lower()
                if any(hint in low for hint in _VISION_MODEL_HINTS):
                    self._cached_vision_model = name
                    return name
        except Exception:
            return None
        return None

    def printed_status(self) -> dict[str, Any]:
        if not self.cfg.enable_printed_ocr:
            return {"available": False, "engine": "paddleocr", "status": "disabled"}
        try:
            import paddleocr  # noqa: F401

            return {
                "available": True,
                "engine": "PaddleOCR (PP-OCRv4)",
                "lang": self.cfg.printed_ocr_lang,
                "status": "ready",
            }
        except ImportError:
            pass

        try:
            import rapidocr  # noqa: F401

            return {"available": True, "engine": "RapidOCR (ONNX)", "lang": self.cfg.printed_ocr_lang, "status": "ready"}
        except ImportError:
            pass

        try:
            import rapidocr_onnxruntime  # noqa: F401

            return {"available": True, "engine": "RapidOCR (ONNX)", "lang": self.cfg.printed_ocr_lang, "status": "ready"}
        except ImportError:
            pass

        try:
            import easyocr  # noqa: F401

            return {"available": True, "engine": "EasyOCR", "lang": self.cfg.printed_ocr_lang, "status": "ready"}
        except ImportError:
            pass

        if shutil.which("tesseract"):
            return {"available": True, "engine": "Tesseract OCR", "lang": self.cfg.printed_ocr_lang, "status": "ready"}

        vision_model = self._find_ollama_vision_model()
        if vision_model:
            return {"available": True, "engine": f"Ollama Vision ({vision_model})", "status": "ready"}

        return {
            "available": False,
            "engine": "PaddleOCR / RapidOCR",
            "status": "not_installed",
            "detail": "Install `paddleocr paddlepaddle` or `rapidocr-onnxruntime` (or pull a local Ollama vision model like `llama3.2-vision`).",
        }

    def handwritten_status(self) -> dict[str, Any]:
        ckpt = inspect_handwritten_checkpoint(self.cfg)
        if ckpt["trained"]:
            return {
                "available": True,
                "trained": True,
                "engine": "MINDORA TrOCR Handwritten (Fine-tuned)",
                "status": "ready",
                **ckpt,
            }
        if ckpt["baseEnabled"]:
            return {
                "available": True,
                "trained": False,
                "engine": f"TrOCR Base ({ckpt['baseModel']})",
                "status": "base_only",
                **ckpt,
            }
        return {
            "available": False,
            "trained": False,
            "engine": "MINDORA Handwritten OCR (TrOCR)",
            "status": "not_configured",
            "detail": (
                "Handwritten OCR model has not been trained yet. Run "
                "weiss_ai/ocr/train_handwritten_trocr.py or set WEISS_ENABLE_BASE_TROCR=true to test base TrOCR."
            ),
            **ckpt,
        }

    def equation_status(self) -> dict[str, Any]:
        for mod_name, label in (("pix2tex.cli", "pix2tex (LatexOCR)"), ("rapid_latex_ocr", "RapidLaTeXOCR")):
            try:
                __import__(mod_name)
                return {"available": True, "engine": label, "status": "ready"}
            except ImportError:
                continue
        return {
            "available": False,
            "engine": "LaTeX Equation OCR (pix2tex / rapid_latex_ocr)",
            "status": "not_installed",
            "detail": "Optional: install `pix2tex` or `rapid_latex_ocr` for dedicated printed/handwritten equation-to-LaTeX extraction.",
        }

    def _get_paddle(self):
        if self._paddle is not None:
            return self._paddle
        try:
            from paddleocr import PaddleOCR
        except ImportError as exc:
            raise OcrNotConfiguredError(
                "PaddleOCR is not installed. Run `pip install paddleocr paddlepaddle` or `pip install rapidocr-onnxruntime`."
            ) from exc

        # Support both PaddleOCR 2.x (use_angle_cls/show_log) and 3.x (use_textline_orientation)
        for kwargs in (
            {"use_angle_cls": True, "lang": self.cfg.printed_ocr_lang, "show_log": False},
            {"use_textline_orientation": True, "lang": self.cfg.printed_ocr_lang},
            {"use_angle_cls": True, "lang": self.cfg.printed_ocr_lang},
            {"lang": self.cfg.printed_ocr_lang},
        ):
            try:
                self._paddle = PaddleOCR(**kwargs)
                return self._paddle
            except (TypeError, ValueError):
                continue
        self._paddle = PaddleOCR()
        return self._paddle

    def _get_rapidocr(self):
        if self._rapidocr is not None:
            return self._rapidocr
        try:
            from rapidocr import RapidOCR  # type: ignore

            self._rapidocr = RapidOCR()
            return self._rapidocr
        except ImportError:
            from rapidocr_onnxruntime import RapidOCR  # type: ignore

            self._rapidocr = RapidOCR()
            return self._rapidocr

    def _get_easyocr(self):
        if self._easyocr is not None:
            return self._easyocr
        import easyocr  # type: ignore

        self._easyocr = easyocr.Reader([self.cfg.printed_ocr_lang or "en"], gpu=False, verbose=False)
        return self._easyocr

    def _get_trocr(self):
        if self._trocr_model is not None and self._trocr_processor is not None:
            return self._trocr_processor, self._trocr_model

        ckpt = inspect_handwritten_checkpoint(self.cfg)
        if not ckpt["trained"] and not ckpt["baseEnabled"]:
            raise OcrNotConfiguredError(
                "Handwritten OCR is not trained/configured yet. Prepare a dataset and run "
                "`python -m weiss_ai.ocr.train_handwritten_trocr`, or enable base preview with WEISS_ENABLE_BASE_TROCR=true."
            )

        try:
            import torch
            from transformers import TrOCRProcessor, VisionEncoderDecoderModel
        except ImportError as exc:
            raise OcrNotConfiguredError("transformers and torch are required for handwritten OCR.") from exc

        model_source = str(self.cfg.handwritten_adapter_dir) if ckpt["trained"] else self.cfg.handwritten_base_model_id
        self._trocr_processor = TrOCRProcessor.from_pretrained(model_source)
        self._trocr_model = VisionEncoderDecoderModel.from_pretrained(model_source)
        if torch.cuda.is_available():
            self._trocr_model = self._trocr_model.to("cuda")
        self._trocr_model.eval()
        return self._trocr_processor, self._trocr_model

    @staticmethod
    def _decode_image(image_bytes: bytes | None = None, image_base64: str | None = None) -> Image.Image:
        try:
            from PIL import Image
        except ImportError as exc:
            raise OcrNotConfiguredError("Pillow (PIL) is required to decode OCR images.") from exc

        if image_bytes is None:
            if not image_base64:
                raise ValueError("Provide image_bytes or image_base64.")
            raw = image_base64.split(",", 1)[-1]
            image_bytes = base64.b64decode(raw)
        return Image.open(io.BytesIO(image_bytes)).convert("RGB")

    @staticmethod
    def _enhance_for_ocr(image: Image.Image) -> Image.Image:
        from PIL import ImageEnhance, ImageOps

        w, h = image.size
        enhanced = image
        if w < 1200:
            scale = min(2.0, 1200.0 / max(1, w))
            enhanced = enhanced.resize((int(w * scale), int(h * scale)))
        gray = ImageOps.autocontrast(enhanced.convert("L"), cutoff=1)
        sharp = ImageEnhance.Contrast(gray).enhance(1.35).convert("RGB")
        return sharp

    @staticmethod
    def _parse_paddle_result(result: Any) -> list[dict[str, Any]]:
        lines: list[dict[str, Any]] = []
        if not result:
            return lines

        first = result[0] if isinstance(result, (list, tuple)) else result

        # PaddleOCR 3.x OCRResult / dict style: {"rec_texts": [...], "rec_scores": [...], "dt_polys": [...]}
        rec_texts = None
        rec_scores = None
        dt_polys = None
        if isinstance(first, dict):
            rec_texts = first.get("rec_texts")
            rec_scores = first.get("rec_scores")
            dt_polys = first.get("dt_polys") or first.get("rec_polys")
        elif hasattr(first, "rec_texts") or (hasattr(first, "get") and first.get("rec_texts") is not None):
            rec_texts = getattr(first, "rec_texts", None) or (first.get("rec_texts") if hasattr(first, "get") else None)
            rec_scores = getattr(first, "rec_scores", None) or (first.get("rec_scores") if hasattr(first, "get") else None)
            dt_polys = (
                getattr(first, "dt_polys", None)
                or getattr(first, "rec_polys", None)
                or (first.get("dt_polys") if hasattr(first, "get") else None)
            )

        if rec_texts is not None:
            for idx, raw_t in enumerate(rec_texts):
                txt = str(raw_t or "").strip()
                if not txt:
                    continue
                conf = float(rec_scores[idx]) if rec_scores is not None and idx < len(rec_scores) else 0.0
                poly = dt_polys[idx] if dt_polys is not None and idx < len(dt_polys) else []
                bbox = [[round(float(pt[0]), 1), round(float(pt[1]), 1)] for pt in poly] if poly is not None else []
                lines.append({"text": txt, "confidence": round(conf, 4), "bbox": bbox})
        elif isinstance(first, list):
            # PaddleOCR 2.x list format: [[bbox, (text, conf)], ...]
            for entry in first:
                if not entry or len(entry) < 2:
                    continue
                bbox_raw, text_pair = entry[0], entry[1]
                text = str(text_pair[0]).strip()
                confidence = float(text_pair[1]) if len(text_pair) > 1 else 0.0
                if text:
                    lines.append(
                        {
                            "text": text,
                            "confidence": round(confidence, 4),
                            "bbox": [[round(float(pt[0]), 1), round(float(pt[1]), 1)] for pt in bbox_raw],
                        }
                    )

        lines.sort(key=lambda item: (item["bbox"][0][1] if item["bbox"] else 0.0, item["bbox"][0][0] if item["bbox"] else 0.0))
        return lines

    def _run_paddle_on_image(self, image: Image.Image) -> list[dict[str, Any]]:
        import numpy as np

        ocr = self._get_paddle()
        arr = np.array(image)
        result = None
        if hasattr(ocr, "ocr"):
            try:
                result = ocr.ocr(arr, cls=True)
            except TypeError:
                try:
                    result = ocr.ocr(arr)
                except Exception:
                    result = None
        if result is None and hasattr(ocr, "predict"):
            result = ocr.predict(arr)
        return self._parse_paddle_result(result)

    def _extract_with_rapidocr(self, image: Image.Image) -> tuple[str, list[dict[str, Any]]]:
        import numpy as np

        ocr = self._get_rapidocr()
        raw_out = ocr(np.array(image))
        lines: list[dict[str, Any]] = []

        # Modern `rapidocr` v2/v3 returns RapidOCROutput(boxes, txts, scores)
        txts = getattr(raw_out, "txts", None)
        if txts is not None:
            boxes = getattr(raw_out, "boxes", None)
            scores = getattr(raw_out, "scores", None)
            for idx, raw_t in enumerate(txts or []):
                text = str(raw_t or "").strip()
                if not text:
                    continue
                conf = float(scores[idx]) if scores is not None and idx < len(scores) else 0.0
                box = boxes[idx] if boxes is not None and idx < len(boxes) else []
                bbox = [[round(float(pt[0]), 1), round(float(pt[1]), 1)] for pt in box] if box is not None else []
                lines.append({"text": text, "confidence": round(conf, 4), "bbox": bbox})
        else:
            # Legacy `rapidocr_onnxruntime` returns (result_list, elapse)
            result = raw_out[0] if isinstance(raw_out, tuple) else raw_out
            for entry in result or []:
                if not entry or len(entry) < 2:
                    continue
                bbox_raw, text = entry[0], str(entry[1]).strip()
                conf = float(entry[2]) if len(entry) > 2 else 0.0
                if text:
                    lines.append(
                        {
                            "text": text,
                            "confidence": round(conf, 4),
                            "bbox": [[round(float(pt[0]), 1), round(float(pt[1]), 1)] for pt in bbox_raw],
                        }
                    )

        lines.sort(key=lambda item: (item["bbox"][0][1] if item["bbox"] else 0.0, item["bbox"][0][0] if item["bbox"] else 0.0))
        return "\n".join(line["text"] for line in lines), lines

    def _extract_with_easyocr(self, image: Image.Image) -> tuple[str, list[dict[str, Any]]]:
        import numpy as np

        reader = self._get_easyocr()
        res = reader.readtext(np.array(image))
        lines: list[dict[str, Any]] = []
        for entry in res or []:
            if not entry or len(entry) < 2:
                continue
            bbox_raw, text = entry[0], str(entry[1]).strip()
            conf = float(entry[2]) if len(entry) > 2 else 0.0
            if text:
                lines.append(
                    {
                        "text": text,
                        "confidence": round(conf, 4),
                        "bbox": [[round(float(pt[0]), 1), round(float(pt[1]), 1)] for pt in bbox_raw],
                    }
                )
        lines.sort(key=lambda item: (item["bbox"][0][1] if item["bbox"] else 0.0, item["bbox"][0][0] if item["bbox"] else 0.0))
        return "\n".join(line["text"] for line in lines), lines

    @staticmethod
    def _extract_with_tesseract(image: Image.Image) -> tuple[str, list[dict[str, Any]]]:
        try:
            import pytesseract  # type: ignore

            txt = pytesseract.image_to_string(image).strip()
            lines = [{"text": line.strip(), "confidence": None, "bbox": []} for line in txt.splitlines() if line.strip()]
            return "\n".join(l["text"] for l in lines), lines
        except ImportError:
            pass

        tbin = shutil.which("tesseract")
        if not tbin:
            raise OcrNotConfiguredError("Tesseract is not installed.")
        with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
            img_path = tmp.name
        try:
            image.save(img_path, format="PNG")
            proc = subprocess.run([tbin, img_path, "stdout"], capture_output=True, text=True, timeout=30, check=False)
            txt = (proc.stdout or "").strip()
            lines = [{"text": line.strip(), "confidence": None, "bbox": []} for line in txt.splitlines() if line.strip()]
            return "\n".join(l["text"] for l in lines), lines
        finally:
            try:
                os.unlink(img_path)
            except OSError:
                pass

    def _extract_with_ollama_vision(self, image: Image.Image, *, mode: str = "printed") -> tuple[str, list[dict[str, Any]], str]:
        vision_model = self._find_ollama_vision_model()
        if not vision_model:
            raise OcrNotConfiguredError("No Ollama vision model found.")
        import httpx

        buf = io.BytesIO()
        image.save(buf, format="PNG")
        img_b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        prompt = (
            "Transcribe ALL visible printed text, handwritten notes, headings, and mathematical/scientific equations verbatim from this page image. "
            "Format mathematical equations in LaTeX ($...$ inline, $$...$$ display). Return only the transcribed text."
            if mode == "handwritten"
            else "Transcribe ALL visible printed text, headings, tables, and formulas verbatim from this page image in clean reading order. Return only the transcribed text."
        )
        resp = httpx.post(
            f"{self.cfg.ollama_url}/api/chat",
            json={
                "model": vision_model,
                "stream": False,
                "options": {"temperature": 0.1, "num_predict": 2048},
                "messages": [{"role": "user", "content": prompt, "images": [img_b64]}],
            },
            timeout=90.0,
        )
        if resp.status_code >= 400:
            raise OcrNotConfiguredError(f"Ollama Vision returned HTTP {resp.status_code}")
        txt = str(resp.json().get("message", {}).get("content", "")).strip()
        lines = [{"text": line.strip(), "confidence": None, "bbox": []} for line in txt.splitlines() if line.strip()]
        return txt, lines, f"Ollama Vision ({vision_model})"

    def extract_printed(
        self,
        *,
        image_bytes: bytes | None = None,
        image_base64: str | None = None,
        page_number: int = 1,
    ) -> dict[str, Any]:
        """Extract printed text via PaddleOCR (v2/v3), with RapidOCR/EasyOCR/Tesseract/Ollama Vision fallbacks."""
        image = self._decode_image(image_bytes=image_bytes, image_base64=image_base64)
        enhanced = self._enhance_for_ocr(image)
        any_engine_ran = False
        best_empty_result: dict[str, Any] | None = None

        # 1. PaddleOCR
        try:
            lines = self._run_paddle_on_image(image)
            any_engine_ran = True
            if len(" ".join(l["text"] for l in lines)) < 15:
                lines_enh = self._run_paddle_on_image(enhanced)
                if len(" ".join(l["text"] for l in lines_enh)) > len(" ".join(l["text"] for l in lines)):
                    lines = lines_enh
            txt = "\n".join(line["text"] for line in lines).strip()
            result = {
                "mode": "printed",
                "engine": "PaddleOCR",
                "page": page_number,
                "text": txt,
                "lines": lines,
            }
            if txt:
                return result
            best_empty_result = best_empty_result or result
        except OcrNotConfiguredError:
            pass
        except Exception:
            pass

        # 2. RapidOCR (lightweight ONNX PaddleOCR)
        try:
            txt, lines = self._extract_with_rapidocr(image)
            any_engine_ran = True
            if len(txt) < 15:
                txt_e, lines_e = self._extract_with_rapidocr(enhanced)
                if len(txt_e) > len(txt):
                    txt, lines = txt_e, lines_e
            result = {"mode": "printed", "engine": "RapidOCR", "page": page_number, "text": txt.strip(), "lines": lines}
            if result["text"]:
                return result
            best_empty_result = best_empty_result or result
        except ImportError:
            pass
        except Exception:
            pass

        # 3. EasyOCR
        try:
            txt, lines = self._extract_with_easyocr(image)
            any_engine_ran = True
            result = {"mode": "printed", "engine": "EasyOCR", "page": page_number, "text": txt.strip(), "lines": lines}
            if result["text"]:
                return result
            best_empty_result = best_empty_result or result
        except ImportError:
            pass
        except Exception:
            pass

        # 4. Tesseract CLI / pytesseract
        try:
            txt, lines = self._extract_with_tesseract(enhanced)
            any_engine_ran = True
            result = {"mode": "printed", "engine": "Tesseract", "page": page_number, "text": txt.strip(), "lines": lines}
            if result["text"]:
                return result
            best_empty_result = best_empty_result or result
        except OcrNotConfiguredError:
            pass
        except Exception:
            pass

        # 5. Local Ollama Vision model (if installed)
        try:
            txt, lines, eng_name = self._extract_with_ollama_vision(image, mode="printed")
            any_engine_ran = True
            result = {"mode": "printed", "engine": eng_name, "page": page_number, "text": txt.strip(), "lines": lines}
            if result["text"]:
                return result
            best_empty_result = best_empty_result or result
        except OcrNotConfiguredError:
            pass
        except Exception:
            pass

        if any_engine_ran and best_empty_result is not None:
            return best_empty_result

        raise OcrNotConfiguredError(
            "No local OCR engine is installed in MINDORA AI. Install `paddleocr paddlepaddle` or `rapidocr-onnxruntime` in your Python venv, or pull a local Ollama vision model (`ollama pull llama3.2-vision`)."
        )

    @staticmethod
    def _segment_handwritten_lines(image: Image.Image, paddle_ocr=None) -> list[tuple[Image.Image, list[list[float]]]]:
        """Split a full handwritten page into ordered line crops so TrOCR can read multi-line pages."""
        import numpy as np

        w, h = image.size
        # Already a single short line crop
        if h <= 160 and w >= h * 2:
            return [(image, [[0.0, 0.0], [float(w), 0.0], [float(w), float(h)], [0.0, float(h)]])]

        # Strategy 1: Use PaddleOCR text-line detector when available
        if paddle_ocr is not None:
            try:
                det_res = paddle_ocr.ocr(np.array(image), det=True, rec=False, cls=False)
                raw_boxes = det_res[0] if det_res and isinstance(det_res[0], list) else []
                boxes: list[tuple[float, float, float, float, list[list[float]]]] = []
                for box in raw_boxes:
                    xs = [float(pt[0]) for pt in box]
                    ys = [float(pt[1]) for pt in box]
                    x1, x2 = max(0, int(min(xs)) - 8), min(w, int(max(xs)) + 8)
                    y1, y2 = max(0, int(min(ys)) - 6), min(h, int(max(ys)) + 6)
                    if x2 - x1 >= 12 and y2 - y1 >= 10:
                        boxes.append((float(y1), float(x1), float(x2), float(y2), [[round(float(pt[0]), 1), round(float(pt[1]), 1)] for pt in box]))
                if boxes:
                    boxes.sort(key=lambda b: (round(b[0] / 18.0), b[1]))
                    return [(image.crop((int(b[1]), int(b[0]), int(b[2]), int(b[3]))), b[4]) for b in boxes]
            except Exception:
                pass

        # Strategy 2: Ink-density horizontal projection fallback (works without PaddleOCR)
        gray = np.asarray(image.convert("L"), dtype=np.float32)
        bg = float(np.percentile(gray, 85))
        ink = gray < max(40.0, bg - 22.0)
        row_counts = ink.sum(axis=1)
        min_row_ink = max(3, int(w * 0.004))

        crops: list[tuple[Image.Image, list[list[float]]]] = []
        in_band = False
        band_start = 0
        gap_allowance = 6
        gap = 0

        for y in range(h):
            if row_counts[y] >= min_row_ink:
                if not in_band:
                    in_band = True
                    band_start = y
                gap = 0
            elif in_band:
                gap += 1
                if gap > gap_allowance:
                    band_end = y - gap
                    if band_end - band_start >= 12:
                        y1, y2 = max(0, band_start - 5), min(h, band_end + 5)
                        col_ink = ink[y1:y2, :].sum(axis=0)
                        active_cols = np.where(col_ink > 0)[0]
                        x1 = max(0, int(active_cols[0]) - 10) if len(active_cols) else 0
                        x2 = min(w, int(active_cols[-1]) + 10) if len(active_cols) else w
                        if x2 - x1 >= 12:
                            bbox = [[float(x1), float(y1)], [float(x2), float(y1)], [float(x2), float(y2)], [float(x1), float(y2)]]
                            crops.append((image.crop((x1, y1, x2, y2)), bbox))
                    in_band = False
                    gap = 0

        if in_band and (h - band_start) >= 12:
            y1, y2 = max(0, band_start - 5), h
            bbox = [[0.0, float(y1)], [float(w), float(y1)], [float(w), float(y2)], [0.0, float(y2)]]
            crops.append((image.crop((0, y1, w, y2)), bbox))

        return crops or [(image, [[0.0, 0.0], [float(w), 0.0], [float(w), float(h)], [0.0, float(h)]])]

    def extract_handwritten(
        self,
        *,
        image_bytes: bytes | None = None,
        image_base64: str | None = None,
        page_number: int = 1,
    ) -> dict[str, Any]:
        """Separate handwritten OCR pipeline using TrOCR, with local Ollama Vision fallback when unconfigured."""
        image = self._decode_image(image_bytes=image_bytes, image_base64=image_base64)
        try:
            import torch

            processor, model = self._get_trocr()
        except OcrNotConfiguredError as exc:
            # Try local Ollama vision model for handwriting before raising
            try:
                txt, lines, eng_name = self._extract_with_ollama_vision(image, mode="handwritten")
                return {
                    "mode": "handwritten",
                    "engine": eng_name,
                    "trained": False,
                    "page": page_number,
                    "text": txt,
                    "lines": lines,
                }
            except OcrNotConfiguredError:
                raise exc

        paddle_detector = None
        try:
            import paddleocr  # noqa: F401

            paddle_detector = self._get_paddle()
        except Exception:
            paddle_detector = None

        segments = self._segment_handwritten_lines(image, paddle_ocr=paddle_detector)
        is_cuda = next(model.parameters()).is_cuda
        lines_out: list[dict[str, Any]] = []

        # Batch line crops for fast GPU/CPU inference
        batch_size = 8
        for start in range(0, len(segments), batch_size):
            batch = segments[start : start + batch_size]
            imgs = [seg[0] for seg in batch]
            pixel_values = processor(images=imgs, return_tensors="pt").pixel_values
            if is_cuda:
                pixel_values = pixel_values.to("cuda")
            with torch.no_grad():
                generated_ids = model.generate(pixel_values, max_new_tokens=96)
            decoded = processor.batch_decode(generated_ids, skip_special_tokens=True)
            for (_, bbox), raw_txt in zip(batch, decoded):
                txt = raw_txt.strip()
                if txt:
                    lines_out.append({"text": txt, "confidence": None, "bbox": bbox})

        full_text = "\n".join(line["text"] for line in lines_out)
        ckpt = inspect_handwritten_checkpoint(self.cfg)
        return {
            "mode": "handwritten",
            "engine": "TrOCR",
            "trained": ckpt["trained"],
            "page": page_number,
            "text": full_text,
            "lines": lines_out,
        }

    def _get_latex_ocr(self):
        if self._latex_ocr is not None:
            return self._latex_ocr
        try:
            from pix2tex.cli import LatexOCR

            self._latex_ocr = ("pix2tex", LatexOCR())
            return self._latex_ocr
        except ImportError:
            pass
        try:
            from rapid_latex_ocr import LatexOCR as RapidLatexOCR

            self._latex_ocr = ("rapid_latex_ocr", RapidLatexOCR())
            return self._latex_ocr
        except ImportError as exc:
            raise OcrNotConfiguredError(
                "No equation OCR package is installed. Install `pix2tex` or `rapid_latex_ocr` inside your MINDORA AI Python environment."
            ) from exc

    def extract_equation(
        self,
        *,
        image_bytes: bytes | None = None,
        image_base64: str | None = None,
        page_number: int = 1,
    ) -> dict[str, Any]:
        """Extract mathematical equations into wrapped $$...$$ LaTeX using local pix2tex/RapidLaTeXOCR."""
        image = self._decode_image(image_bytes=image_bytes, image_base64=image_base64)
        engine_name, model = self._get_latex_ocr()
        raw = model(image)
        latex = str(raw[0] if isinstance(raw, tuple) else raw or "").strip()
        wrapped = f"$$\n{latex}\n$$" if latex and not latex.startswith("$") else latex
        return {
            "mode": "equation",
            "engine": engine_name,
            "page": page_number,
            "latex": latex,
            "text": wrapped,
        }


