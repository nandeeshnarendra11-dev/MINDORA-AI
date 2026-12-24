# WEISS AI Architecture & Dual-AI System Specification

## 1. Repository Audit & Preservation Summary

WEISS OS runs an Express + Vite frontend (`server.ts`, `src/`) with an existing Google Gemini integration:

- **Preserved Gemini Endpoints (`server.ts`)**: `GET /api/health`, `POST /api/chat`, `POST /api/ai/topics`, `POST /api/ai/quiz`, `POST /api/ai/studio`.
- **Preserved Frontend Modules**: PDF.js browser extraction (`src/services/pdf-text.js`), notebook/library store (`src/data/store.js`), AI Studio workspace (`src/services/studio.js`, supporting `summary`, `notes`, `report`, `table`, `mindmap`, `slides`, `audio`, `video`, `infographic`, `flashcards`), chat views, and flashcards.
- **Upgrade Strategy**: Introduce a completely independent **WEISS AI** stack (`weiss_ai/` Python backend + `/api/weiss/*` Node proxy + UI provider selector) without modifying or degrading any Gemini route or behavior.

---

## 2. Dual-AI Routing Architecture

```text
+-------------------------------------------------------------------+
|                        WEISS OS Frontend                          |
|  Topbar / Assistant / Chat Widget / Settings AI Selector          |
|   [ Gemini AI (Existing) ]     vs     [ WEISS AI (My Own AI) ]    |
+-----------------------------+-------------------------------------+
                              |
              getAiProvider() in src/data/store.js
                              |
        +---------------------+---------------------+
        | 'gemini' (unchanged)                      | 'weiss' (strictly isolated)
        v                                           v
  /api/chat                                 /api/weiss/health
  /api/ai/topics                            /api/weiss/chat
  /api/ai/quiz                              /api/weiss/ai/topics
  /api/ai/studio                            /api/weiss/ai/quiz
        |                                   /api/weiss/ai/studio
        v                                   /api/weiss/pdf/process
  Google Gemini API                         /api/weiss/ocr/extract
  (process.env.GEMINI_API_KEY)              /api/weiss/knowledge/*
                                                    |
                                  server/weiss-ai-proxy.ts
                             (injects Authorization: Bearer WEISS_AI_API_KEY)
                                                    |
                                     WEISS_AI_URL (Local or Cloud GPU)
                                                    |
                                                    v
                                  +----------------------------------+
                                  |   weiss_ai/app.py (FastAPI)      |
                                  |  - WEISS LLM (Qwen2.5-3B QLoRA   |
                                  |    or Ollama qwen2.5:3b)         |
                                  |  - WEISS OCR (PaddleOCR printed  |
                                  |    + TrOCR handwritten)          |
                                  |  - WEISS PDF Engine (PyMuPDF +   |
                                  |    pdfplumber + OCR fallback)    |
                                  |  - WEISS Knowledge Engine        |
                                  |    (bge-small-en-v1.5 + FAISS)   |
                                  +----------------------------------+
```

### Strict Isolation & Honesty Guarantees
1. **Zero Gemini Fallback**: When `WEISS AI` is selected and unreachable, `/api/weiss/*` returns HTTP `503` (`WEISS_AI_UNAVAILABLE`) or `{ running: false, status: "unavailable" }` on `/health`. Gemini is never invoked as a fallback.
2. **Honest Training State**: `inspect_llm_checkpoint()` and `inspect_handwritten_checkpoint()` in `weiss_ai/config.py` mark a model as `trained: true` only when both model weight files and a completed `training_manifest.json` (`"training_completed": true`) exist on disk.
3. **Server-Side Secret Boundary**: `WEISS_AI_API_KEY` and `WEISS_AI_URL` live strictly in server environment variables (`server/weiss-ai-proxy.ts`), never shipped in browser bundles.

---

## 3. RTX 4050 (6 GB VRAM) Memory Budget

| Component | Model Choice | Placement | Estimated Memory |
| :--- | :--- | :--- | :--- |
| **WEISS LLM (Inference)** | `Qwen/Qwen2.5-3B-Instruct` (4-bit NF4) or Ollama `qwen2.5:3b` (`Q4_K_M`) | GPU VRAM | ~2.2 – 2.6 GB |
| **WEISS LLM (QLoRA Training)** | 4-bit NF4 base + LoRA (`r=16`, `batch_size=1`, `grad_accum=8`, `max_seq_len=1024`, gradient checkpointing, `paged_adamw_8bit`) | GPU VRAM | ~4.4 – 4.9 GB |
| **WEISS Knowledge Embeddings** | `BAAI/bge-small-en-v1.5` (384-d) + FAISS `IndexFlatIP` | System RAM / CPU (`WEISS_EMBED_DEVICE=cpu`) | ~0.2 GB RAM |
| **WEISS Printed OCR** | PaddleOCR `PP-OCRv4` | CPU (or GPU on demand) | ~0.4 GB RAM |
| **WEISS Handwritten OCR** | `microsoft/trocr-base-handwritten` (separate pipeline, loaded on demand) | CPU / GPU | ~1.3 GB |

7B/8B models in FP16 (~14–16 GB) exceed 6 GB VRAM and would cause CUDA OOM errors during fine-tuning. `Qwen2.5-3B-Instruct` with 4-bit NF4 quantization leaves reliable headroom for context caches and OCR/PDF processing on the ASUS ROG Strix G16.
