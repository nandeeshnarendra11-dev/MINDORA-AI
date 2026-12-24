"""Automated unit tests for WEISS AI modules (config, PDF chunking, OCR metrics, dataset prep, retrieval, JSON parsing)."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from weiss_ai.config import WeissConfig, inspect_handwritten_checkpoint, inspect_llm_checkpoint, load_config
from weiss_ai.knowledge.engine import WeissKnowledgeEngine
from weiss_ai.llm.engine import WeissLlmEngine, _extract_json_object
from weiss_ai.llm.prepare_dataset import format_chat_record, prepare_dataset
from weiss_ai.ocr.engine import WeissOcrEngine
from weiss_ai.ocr.evaluate_ocr import compute_cer, compute_wer, evaluate_pairs
from weiss_ai.ocr.prepare_ocr_dataset import build_ocr_manifests
from weiss_ai.pdf_engine.processor import WeissPdfEngine, chunk_text


def _make_cfg(tmp_dir: Path, **overrides) -> WeissConfig:
    base = load_config()
    data = {
        **base.__dict__,
        "adapter_dir": tmp_dir / "llm_ckpt",
        "handwritten_adapter_dir": tmp_dir / "ocr_ckpt",
        "vector_store_dir": tmp_dir / "vector_store",
        **overrides,
    }
    return WeissConfig(**data)


class TestWeissConfigHonesty(unittest.TestCase):
    def test_untrained_checkpoints_reported_honestly(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = _make_cfg(Path(tmp))
            llm_info = inspect_llm_checkpoint(cfg)
            ocr_info = inspect_handwritten_checkpoint(cfg)
            self.assertFalse(llm_info["trained"])
            self.assertFalse(llm_info["hasAdapterFiles"])
            self.assertEqual(llm_info["version"], "base-only")
            self.assertFalse(ocr_info["trained"])
            self.assertFalse(ocr_info["hasWeights"])

    def test_adapter_without_manifest_is_not_marked_trained(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ckpt_dir = root / "llm_ckpt"
            ckpt_dir.mkdir(parents=True)
            (ckpt_dir / "adapter_config.json").write_text("{}", encoding="utf-8")
            cfg = _make_cfg(root)
            info = inspect_llm_checkpoint(cfg)
            self.assertTrue(info["hasAdapterFiles"])
            self.assertFalse(info["trained"])

    def test_completed_training_manifest_marks_trained(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ckpt_dir = root / "llm_ckpt"
            ckpt_dir.mkdir(parents=True)
            (ckpt_dir / "adapter_config.json").write_text("{}", encoding="utf-8")
            (ckpt_dir / "training_manifest.json").write_text(
                json.dumps({"training_completed": True, "model_version": "qlora-v2"}),
                encoding="utf-8",
            )
            cfg = _make_cfg(root)
            info = inspect_llm_checkpoint(cfg)
            self.assertTrue(info["trained"])
            self.assertEqual(info["version"], "qlora-v2")


class TestPdfChunkingAndOcrMetrics(unittest.TestCase):
    def test_chunk_text_empty_and_short(self):
        self.assertEqual(chunk_text("   \n\t "), [])
        self.assertEqual(chunk_text("Short study note.", chunk_size=200), ["Short study note."])

    def test_chunk_text_overlap_and_coverage(self):
        sentences = [f"Sentence {i} explains virtual memory paging clearly." for i in range(30)]
        full = " ".join(sentences)
        chunks = chunk_text(full, chunk_size=260, overlap=50)
        self.assertGreater(len(chunks), 3)
        for ch in chunks:
            self.assertLessEqual(len(ch), 265)
        self.assertIn("Sentence 0", chunks[0])
        self.assertIn("Sentence 29", chunks[-1])

    def test_ocr_cer_and_wer(self):
        self.assertEqual(compute_cer("hello", "hello"), 0.0)
        self.assertEqual(compute_wer("virtual memory paging", "virtual memory paging"), 0.0)
        self.assertAlmostEqual(compute_cer("cat", "cut"), 1 / 3, places=4)
        self.assertAlmostEqual(compute_wer("one two three", "one four three"), 1 / 3, places=4)

        summary = evaluate_pairs([("abc", "abc"), ("ab", "ax")])
        self.assertEqual(summary["samples"], 2)
        self.assertAlmostEqual(summary["cer"], 0.2, places=4)
        self.assertEqual(summary["charAccuracyPct"], 80.0)


class TestDatasetPreparation(unittest.TestCase):
    def test_llm_starter_dataset_preparation(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "llm_ds"
            summary = prepare_dataset(input_jsonl=None, output_dir=out_dir)
            self.assertGreaterEqual(summary["trainSamples"], 2)
            self.assertTrue((out_dir / "train.jsonl").exists())
            self.assertTrue((out_dir / "val.jsonl").exists())

            formatted = format_chat_record({"instruction": "Summarize", "input": "Topic X", "output": "{}"})
            self.assertIn("<|im_start|>user", formatted["text"])
            self.assertIn("<|im_start|>assistant", formatted["text"])

    def test_ocr_manifest_builder(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            img_dir = root / "imgs"
            img_dir.mkdir()
            (img_dir / "line1.png").write_bytes(b"fake-png")
            (img_dir / "line2.png").write_bytes(b"fake-png")
            (img_dir / "line3.png").write_bytes(b"fake-png")
            labels = root / "labels.tsv"
            labels.write_text("line1.png\tOhm Law\nline2.png\tKirchhoff\nline3.png\tPaging\n", encoding="utf-8")

            summary = build_ocr_manifests(img_dir, labels, root / "out")
            self.assertEqual(summary["totalSamples"], 3)
            self.assertTrue((root / "out" / "paddle_rec_train.txt").exists())
            self.assertTrue((root / "out" / "trocr_train.jsonl").exists())


class TestLlmAndKnowledgeUtilities(unittest.TestCase):
    def test_extract_json_object_handles_markdown_fences(self):
        raw = 'Here is output:\n```json\n{"heading": "BFS", "answer": ["Layer order"]}\n```'
        parsed = _extract_json_object(raw)
        self.assertEqual(parsed["heading"], "BFS")
        self.assertEqual(parsed["answer"], ["Layer order"])

    def test_lexical_fallback_retrieval_grounds_and_refuses_unrelated(self):
        sources = [
            {
                "id": "doc1",
                "title": "OS Notes.pdf",
                "pages": [
                    {"page": 1, "text": "Deadlock requires mutual exclusion, hold and wait, no preemption, circular wait."},
                    {"page": 2, "text": "Banker algorithm checks safe resource allocation sequences."},
                ],
            }
        ]
        hits = WeissKnowledgeEngine.lexical_fallback_retrieve("circular wait deadlock", sources)
        self.assertEqual(len(hits), 1)
        self.assertEqual(hits[0]["page"], 1)

        empty_hits = WeissKnowledgeEngine.lexical_fallback_retrieve("photosynthesis chlorophyll", sources)
        self.assertEqual(empty_hits, [])

    def test_engines_instantiate_cleanly_without_gpu(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = _make_cfg(Path(tmp), llm_backend="transformers", require_trained_llm=True)
            llm = WeissLlmEngine(cfg)
            ocr = WeissOcrEngine(cfg)
            pdf = WeissPdfEngine(cfg, ocr)
            knowledge = WeissKnowledgeEngine(cfg)

            llm_h = llm.health()
            self.assertFalse(llm_h["trained"])
            self.assertEqual(ocr.handwritten_status()["status"], "not_configured")
            self.assertIn("available", pdf.status())
            self.assertEqual(knowledge.status()["indexedDocuments"], 0)


class TestPdfOcrFallback(unittest.TestCase):
    def _run_with_mock_fitz(self, pdf_engine: WeissPdfEngine, *, handwritten: bool):
        from unittest.mock import MagicMock, patch

        fake_pix = MagicMock()
        fake_pix.tobytes.return_value = b"fake-png-bytes"

        fake_page = MagicMock()
        fake_page.get_text.return_value = {"blocks": []}
        fake_page.get_pixmap.return_value = fake_pix

        fake_doc = MagicMock()
        fake_doc.is_encrypted = False
        fake_doc.page_count = 1
        fake_doc.load_page.return_value = fake_page

        fake_fitz = MagicMock()
        fake_fitz.open.return_value = fake_doc

        with patch.dict(sys.modules, {"fitz": fake_fitz}):
            return pdf_engine.process_pdf_bytes(
                b"%PDF-1.4\n%%EOF",
                doc_id="scan1",
                doc_title="Handwritten.pdf",
                use_ocr_for_scanned=True,
                handwritten=handwritten,
            )

    def test_auto_mode_switches_to_handwritten_when_printed_ocr_is_sparse(self):
        from unittest.mock import MagicMock

        with tempfile.TemporaryDirectory() as tmp:
            cfg = _make_cfg(Path(tmp), enable_base_handwritten_ocr=True)
            ocr = WeissOcrEngine(cfg)
            ocr.printed_status = MagicMock(return_value={"available": True})
            ocr.handwritten_status = MagicMock(return_value={"available": True})
            ocr.extract_printed = MagicMock(return_value={"mode": "printed", "text": "x", "lines": []})
            ocr.extract_handwritten = MagicMock(
                return_value={"mode": "handwritten", "text": "Ohm law states V = I * R", "lines": []}
            )

            pdf = WeissPdfEngine(cfg, ocr)
            result = self._run_with_mock_fitz(pdf, handwritten=False)

            self.assertEqual(result["ocrPages"], 1)
            self.assertEqual(result["pages"][0]["extractionMethod"], "ocr_handwritten")
            self.assertIn("Ohm law states V = I * R", result["pages"][0]["text"])

    def test_auto_mode_uses_handwritten_when_paddleocr_missing(self):
        from unittest.mock import MagicMock
        from weiss_ai.ocr.engine import OcrNotConfiguredError

        with tempfile.TemporaryDirectory() as tmp:
            cfg = _make_cfg(Path(tmp), enable_base_handwritten_ocr=True)
            ocr = WeissOcrEngine(cfg)
            ocr.handwritten_status = MagicMock(return_value={"available": True})
            ocr.extract_printed = MagicMock(side_effect=OcrNotConfiguredError("PaddleOCR missing"))
            ocr.extract_handwritten = MagicMock(
                return_value={"mode": "handwritten", "text": "Kirchhoff current law notes", "lines": []}
            )

            pdf = WeissPdfEngine(cfg, ocr)
            result = self._run_with_mock_fitz(pdf, handwritten=False)

            self.assertEqual(result["ocrPages"], 1)
            self.assertEqual(result["pages"][0]["extractionMethod"], "ocr_handwritten")
            self.assertIn("Kirchhoff current law notes", result["pages"][0]["text"])

    def test_handwritten_request_falls_back_to_printed_when_trocr_not_configured(self):
        from unittest.mock import MagicMock
        from weiss_ai.ocr.engine import OcrNotConfiguredError

        with tempfile.TemporaryDirectory() as tmp:
            cfg = _make_cfg(Path(tmp))
            ocr = WeissOcrEngine(cfg)
            ocr.printed_status = MagicMock(return_value={"available": True})
            ocr.extract_handwritten = MagicMock(side_effect=OcrNotConfiguredError("TrOCR not configured"))
            ocr.extract_printed = MagicMock(
                return_value={"mode": "printed", "text": "Printed scan paragraph line", "lines": []}
            )

            pdf = WeissPdfEngine(cfg, ocr)
            result = self._run_with_mock_fitz(pdf, handwritten=True)

            self.assertEqual(result["ocrPages"], 1)
            self.assertEqual(result["pages"][0]["extractionMethod"], "ocr_printed")
            self.assertTrue(any("Falling back to PaddleOCR" in w for w in result["warnings"]))

    def test_equation_ocr_status_and_extract_wrapper(self):
        from unittest.mock import MagicMock

        with tempfile.TemporaryDirectory() as tmp:
            cfg = _make_cfg(Path(tmp))
            ocr = WeissOcrEngine(cfg)
            eq_status = ocr.equation_status()
            self.assertIn("available", eq_status)
            ocr._decode_image = MagicMock(return_value="img")
            ocr._get_latex_ocr = MagicMock(return_value=("pix2tex", lambda _img: r"\frac{a}{b} + c^2"))
            out = ocr.extract_equation(image_base64="AAAA", page_number=3)
            self.assertEqual(out["mode"], "equation")
            self.assertEqual(out["page"], 3)
            self.assertIn(r"\frac{a}{b} + c^2", out["text"])
            self.assertTrue(out["text"].startswith("$$"))

    def test_extract_json_handles_think_tags_and_latex_escapes(self):
        raw = (
            "<think>Let me solve this carefully.</think>\n"
            '{"heading": "Quadratic Formula", "answer": ["Use $x = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a}$ and $\\theta$."], "bullets": [], "sources": []}'
        )
        parsed = _extract_json_object(raw)
        self.assertEqual(parsed["heading"], "Quadratic Formula")
        self.assertIn("frac", parsed["answer"][0])

    def test_parse_paddle_v3_dict_result(self):
        v3_res = [
            {
                "rec_texts": ["Second line", "First line"],
                "rec_scores": [0.95, 0.99],
                "dt_polys": [
                    [[10, 40], [100, 40], [100, 60], [10, 60]],
                    [[10, 10], [100, 10], [100, 30], [10, 30]],
                ],
            }
        ]
        lines = WeissOcrEngine._parse_paddle_result(v3_res)
        self.assertEqual([l["text"] for l in lines], ["First line", "Second line"])

    def test_pdf_triggers_ocr_when_page_has_images_and_short_header_text(self):
        from unittest.mock import MagicMock, patch

        with tempfile.TemporaryDirectory() as tmp:
            cfg = _make_cfg(Path(tmp))
            ocr = WeissOcrEngine(cfg)
            ocr.extract_printed = MagicMock(
                return_value={
                    "mode": "printed",
                    "text": "Scanned lecture diagram explanation covering Kirchhoff voltage law around a closed loop equals zero.",
                    "lines": [],
                }
            )
            pdf = WeissPdfEngine(cfg, ocr)

            fake_pix = MagicMock()
            fake_pix.tobytes.return_value = b"fake-png"
            fake_page = MagicMock()
            fake_page.get_text.return_value = {
                "blocks": [
                    {
                        "type": 0,
                        "lines": [{"spans": [{"text": "Lecture 1 - Page Header Watermark Only", "size": 12.0, "flags": 0}]}],
                    }
                ]
            }
            fake_page.get_images.return_value = [(1, 0, 800, 600)]
            fake_page.get_pixmap.return_value = fake_pix

            fake_doc = MagicMock()
            fake_doc.is_encrypted = False
            fake_doc.page_count = 1
            fake_doc.load_page.return_value = fake_page
            fake_fitz = MagicMock()
            fake_fitz.open.return_value = fake_doc

            with patch.dict(sys.modules, {"fitz": fake_fitz}):
                res = pdf.process_pdf_bytes(b"%PDF-1.4\n%%EOF", doc_id="imgpdf", doc_title="Slides.pdf")

            self.assertEqual(res["ocrPages"], 1)
            self.assertEqual(res["pages"][0]["extractionMethod"], "ocr_printed")
            self.assertIn("Kirchhoff voltage law", res["pages"][0]["text"])

    def test_rapidocr_supports_modern_output_and_legacy_tuple(self):
        from types import SimpleNamespace
        from unittest.mock import MagicMock, patch

        with tempfile.TemporaryDirectory() as tmp:
            cfg = _make_cfg(Path(tmp))
            ocr = WeissOcrEngine(cfg)
            fake_np = MagicMock()
            fake_np.array.side_effect = lambda x: x

            modern_out = SimpleNamespace(
                txts=("Bottom", "Top"),
                scores=(0.91, 0.99),
                boxes=[
                    [[0, 40], [50, 40], [50, 60], [0, 60]],
                    [[0, 10], [50, 10], [50, 30], [0, 30]],
                ],
            )
            ocr._get_rapidocr = MagicMock(return_value=lambda _img: modern_out)
            with patch.dict(sys.modules, {"numpy": fake_np}):
                txt, lines = ocr._extract_with_rapidocr(MagicMock())
            self.assertEqual(txt, "Top\nBottom")
            self.assertEqual([l["confidence"] for l in lines], [0.99, 0.91])

            legacy_out = (
                [
                    [[[0, 50], [40, 50], [40, 70], [0, 70]], "Second", 0.88],
                    [[[0, 5], [40, 5], [40, 20], [0, 20]], "First", 0.97],
                ],
                [0.1],
            )
            ocr._get_rapidocr = MagicMock(return_value=lambda _img: legacy_out)
            with patch.dict(sys.modules, {"numpy": fake_np}):
                txt2, _ = ocr._extract_with_rapidocr(MagicMock())
            self.assertEqual(txt2, "First\nSecond")


class TestStudioNormalizationAndEnv(unittest.TestCase):
    def test_dotenv_loader_sets_missing_keys_without_overwriting_shell(self):
        import os
        from weiss_ai.config import _load_dotenv_if_present

        with tempfile.TemporaryDirectory() as tmp:
            env_file = Path(tmp) / ".env"
            env_file.write_text(
                '# comment\nWEISS_TEST_ENV_KEY="from-dotenv"\nWEISS_TEST_EXISTING="ignored"\n',
                encoding="utf-8",
            )
            os.environ.pop("WEISS_TEST_ENV_KEY", None)
            os.environ["WEISS_TEST_EXISTING"] = "from-shell"
            try:
                _load_dotenv_if_present(env_file)
                self.assertEqual(os.environ.get("WEISS_TEST_ENV_KEY"), "from-dotenv")
                self.assertEqual(os.environ.get("WEISS_TEST_EXISTING"), "from-shell")
            finally:
                os.environ.pop("WEISS_TEST_ENV_KEY", None)
                os.environ.pop("WEISS_TEST_EXISTING", None)

    def test_normalize_studio_payload_recovers_small_llm_aliases(self):
        from weiss_ai.llm.engine import normalize_studio_payload

        notes = normalize_studio_payload("notes", "OS Notes", {"sections": [{"title": "Paging", "points": ["Page table"]}]})
        self.assertEqual(notes["sections"], [{"heading": "Paging", "items": ["Page table"]}])

        cards = normalize_studio_payload("flashcards", "OS", {"flashcards": [{"question": "What is TLB?", "answer": "Translation cache"}]})
        self.assertEqual(cards["cards"], [{"front": "What is TLB?", "back": "Translation cache"}])

        audio = normalize_studio_payload("audio", "OS", {"dialogue": [{"speaker": "Host 1", "line": "Welcome!"}]})
        self.assertEqual(audio["script"], ["Host 1: Welcome!"])

        mm = normalize_studio_payload("mindmap", "OS", {"branches": [{"topic": "Memory", "subtopics": ["Paging", "Segmentation"]}]})
        self.assertEqual(mm["center"], "OS")
        self.assertEqual(mm["branches"], [{"label": "Memory", "children": ["Paging", "Segmentation"]}])

    def test_chat_diagram_normalization_and_fallback(self):
        from weiss_ai.llm.engine import normalize_chat_diagram, synthesize_diagram_from_chat

        diag = normalize_chat_diagram({
            "title": "CPU Scheduling Flow",
            "type": "flowchart",
            "nodes": [
                {"id": "1", "label": "Ready Queue", "kind": "start"},
                {"id": "2", "label": "Timer Interrupt?", "kind": "decision"},
                {"id": "3", "label": "Context Switch", "kind": "end"},
            ],
            "edges": [
                {"from": "1", "to": "2"},
                {"from": "2", "to": "3", "label": "Yes"},
            ],
        })
        self.assertIsNotNone(diag)
        assert diag is not None
        self.assertEqual(diag["type"], "flowchart")
        self.assertEqual(len(diag["nodes"]), 3)
        self.assertEqual(diag["edges"][1]["label"], "Yes")

        # Auto-wires sequential edges when edges omitted
        seq = normalize_chat_diagram({"nodes": ["Fetch", "Decode", "Execute"]})
        assert seq is not None
        self.assertEqual(len(seq["edges"]), 2)

        # Fallback from bullets when small LLM skips diagram object
        fallback = synthesize_diagram_from_chat("Paging Steps", ["Split address into page & offset", "Lookup TLB", "Access physical frame"], [])
        assert fallback is not None
        self.assertEqual(len(fallback["nodes"]), 3)
        self.assertEqual(fallback["nodes"][0]["kind"], "start")
        self.assertEqual(fallback["nodes"][-1]["kind"], "end")


if __name__ == "__main__":
    unittest.main()



