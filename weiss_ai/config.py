"""Central configuration and hardware-aware model registry for WEISS AI."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any


ROOT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = ROOT_DIR.parent
DEFAULT_CHECKPOINTS_DIR = ROOT_DIR / "checkpoints"
DEFAULT_DATA_DIR = ROOT_DIR / "data"


def _load_dotenv_if_present(env_path: Path | None = None) -> None:
    target = env_path or (PROJECT_ROOT / ".env")
    if not target.is_file():
        return
    try:
        for raw_line in target.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            if key.startswith("export "):
                key = key[7:].strip()
            val = val.strip()
            if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
                val = val[1:-1]
            if key:
                os.environ.setdefault(key, val)
    except OSError:
        pass


@dataclass(frozen=True)
class WeissConfig:
    host: str
    port: int
    api_key: str

    # LLM configuration (realistic defaults for RTX 4050 6 GB VRAM)
    llm_backend: str  # "transformers" | "ollama"
    base_model_id: str
    adapter_dir: Path
    require_trained_llm: bool
    quantization: str
    max_new_tokens: int
    ollama_url: str
    ollama_model: str

    # OCR configuration
    enable_printed_ocr: bool
    printed_ocr_lang: str
    handwritten_adapter_dir: Path
    enable_base_handwritten_ocr: bool
    handwritten_base_model_id: str

    # PDF Engine configuration
    max_pdf_pages: int
    scanned_page_char_threshold: int
    chunk_size: int
    chunk_overlap: int

    # Knowledge Engine configuration
    embedding_model_id: str
    embedding_device: str
    vector_store_dir: Path
    retrieval_top_k: int
    retrieval_min_score: float


def load_config() -> WeissConfig:
    _load_dotenv_if_present()
    return WeissConfig(
        host=os.getenv("WEISS_HOST", "127.0.0.1"),
        port=int(os.getenv("WEISS_PORT", "8010")),
        api_key=os.getenv("WEISS_AI_API_KEY", "").strip(),
        llm_backend=os.getenv("WEISS_LLM_BACKEND", "ollama").strip().lower(),
        base_model_id=os.getenv("WEISS_LLM_BASE_MODEL", "Qwen/Qwen2.5-3B-Instruct").strip(),
        adapter_dir=Path(os.getenv("WEISS_LLM_ADAPTER_DIR", str(DEFAULT_CHECKPOINTS_DIR / "weiss-llm-qlora"))),
        require_trained_llm=os.getenv("WEISS_REQUIRE_TRAINED_LLM", "false").strip().lower() == "true",
        quantization=os.getenv("WEISS_LLM_QUANTIZATION", "4bit-nf4").strip(),
        max_new_tokens=int(os.getenv("WEISS_LLM_MAX_TOKENS", "2048")),
        ollama_url=os.getenv("WEISS_OLLAMA_URL", "http://127.0.0.1:11434").strip().rstrip("/"),
        ollama_model=os.getenv("WEISS_OLLAMA_MODEL", "qwen2.5:3b").strip(),
        enable_printed_ocr=os.getenv("WEISS_ENABLE_PRINTED_OCR", "true").strip().lower() != "false",
        printed_ocr_lang=os.getenv("WEISS_OCR_LANG", "en").strip(),
        handwritten_adapter_dir=Path(
            os.getenv("WEISS_OCR_HANDWRITTEN_DIR", str(DEFAULT_CHECKPOINTS_DIR / "weiss-ocr-trocr"))
        ),
        enable_base_handwritten_ocr=os.getenv("WEISS_ENABLE_BASE_TROCR", "false").strip().lower() == "true",
        handwritten_base_model_id=os.getenv("WEISS_OCR_TROCR_MODEL", "microsoft/trocr-base-handwritten").strip(),
        max_pdf_pages=int(os.getenv("WEISS_MAX_PDF_PAGES", "150")),
        scanned_page_char_threshold=int(os.getenv("WEISS_SCANNED_CHAR_THRESHOLD", "35")),
        chunk_size=int(os.getenv("WEISS_CHUNK_SIZE", "750")),
        chunk_overlap=int(os.getenv("WEISS_CHUNK_OVERLAP", "120")),
        embedding_model_id=os.getenv("WEISS_EMBED_MODEL", "BAAI/bge-small-en-v1.5").strip(),
        embedding_device=os.getenv("WEISS_EMBED_DEVICE", "cpu").strip(),
        vector_store_dir=Path(os.getenv("WEISS_VECTOR_DIR", str(DEFAULT_DATA_DIR / "vector_store"))),
        retrieval_top_k=int(os.getenv("WEISS_RETRIEVAL_TOP_K", "6")),
        retrieval_min_score=float(os.getenv("WEISS_RETRIEVAL_MIN_SCORE", "0.18")),
    )


def inspect_llm_checkpoint(cfg: WeissConfig) -> dict[str, Any]:
    """Honestly report whether a real fine-tuned LoRA checkpoint exists on disk."""
    adapter_cfg = cfg.adapter_dir / "adapter_config.json"
    manifest_file = cfg.adapter_dir / "training_manifest.json"
    has_adapter = adapter_cfg.exists()
    manifest: dict[str, Any] = {}
    if manifest_file.exists():
        try:
            manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
        except Exception:
            manifest = {}

    is_trained = bool(has_adapter and manifest.get("training_completed") is True)
    version = manifest.get("model_version") or ("base-only" if not is_trained else "qlora-v1")
    return {
        "trained": is_trained,
        "hasAdapterFiles": has_adapter,
        "checkpointPath": str(cfg.adapter_dir),
        "version": version,
        "baseModel": cfg.base_model_id,
        "trainingDataset": manifest.get("dataset_path"),
        "trainedAt": manifest.get("completed_at"),
    }


def inspect_handwritten_checkpoint(cfg: WeissConfig) -> dict[str, Any]:
    """Honestly report whether handwritten OCR weights have been trained or enabled."""
    cfg_file = cfg.handwritten_adapter_dir / "config.json"
    manifest_file = cfg.handwritten_adapter_dir / "training_manifest.json"
    has_weights = cfg_file.exists()
    manifest: dict[str, Any] = {}
    if manifest_file.exists():
        try:
            manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
        except Exception:
            manifest = {}
    trained = bool(has_weights and manifest.get("training_completed") is True)
    return {
        "trained": trained,
        "hasWeights": has_weights,
        "baseEnabled": cfg.enable_base_handwritten_ocr,
        "checkpointPath": str(cfg.handwritten_adapter_dir),
        "baseModel": cfg.handwritten_base_model_id,
    }
