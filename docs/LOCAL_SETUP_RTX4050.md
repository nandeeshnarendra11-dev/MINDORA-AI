# Local Setup Guide — ASUS ROG Strix G16 (NVIDIA RTX 4050, 6 GB VRAM)

Follow this guide to run **WEISS OS** (Node.js/Vite frontend + proxy) alongside your own **WEISS AI** Python inference server locally on Windows or Linux.

---

## 1. Prerequisites

- **Node.js 20+** and **npm**
- **Python 3.10 or 3.11** (64-bit)
- **NVIDIA Driver + CUDA 12.1+** (`nvidia-smi` should show `NVIDIA GeForce RTX 4050 Laptop GPU`, ~6144 MiB)
- **Optional (Fastest Local LLM Runtime)**: [Ollama](https://ollama.com/)

---

## 2. Node.js WEISS OS Setup

```bash
npm install
```

Create a `.env` file in the project root (copy from `.env.example`):

```env
# Existing Gemini AI (keep configured so Gemini mode continues working)
GEMINI_API_KEY="your-gemini-api-key"

# Local WEISS AI Server
WEISS_AI_URL="http://127.0.0.1:8010"
WEISS_AI_API_KEY="replace-with-random-local-or-cloud-secret"
```

Start WEISS OS (port `3000`):

```bash
npm run dev
```

---

## 3. Python MINDORA AI Backend Setup

Create an isolated Python virtual environment:

```bash
python -m venv .venv
```

### Fast Local Mode (Ollama + RapidOCR + Offline Voice — recommended)
No CUDA compiler or PowerShell script execution needed:

```bash
# Windows PowerShell (works even if Activate.ps1 is restricted):
.\.venv\Scripts\python.exe -m pip install -r weiss_ai/requirements-local.txt

# Linux / macOS:
.venv/bin/python -m pip install -r weiss_ai/requirements-local.txt
```

### Full GPU Training / Transformers QLoRA Mode
```bash
pip install torch --index-url https://download.pytorch.org/whl/cu121
pip install -r weiss_ai/requirements.txt
```

---

## 4. Choose Your Local LLM Runtime Mode

### Option A — Ollama Local Mode (Fastest Startup on 6 GB VRAM)
1. Install Ollama and pull the 3B quantized model:
   ```bash
   ollama pull qwen2.5:3b
   ```
2. Start the MINDORA AI backend (settings in `.env` such as `WEISS_AI_API_KEY` are loaded automatically):
   ```bash
   # Windows PowerShell:
   .\.venv\Scripts\python.exe -m uvicorn weiss_ai.app:app --host 127.0.0.1 --port 8010

   # Linux / macOS:
   .venv/bin/python -m uvicorn weiss_ai.app:app --host 127.0.0.1 --port 8010
   ```

### Option B — Hugging Face Transformers + PEFT 4-bit QLoRA Mode (Your Fine-Tuned Weights)
After completing fine-tuning (`docs/MODEL_TRAINING_GUIDE.md`), launch with:

```bash
export WEISS_LLM_BACKEND=transformers
export WEISS_LLM_BASE_MODEL=Qwen/Qwen2.5-3B-Instruct
export WEISS_LLM_ADAPTER_DIR=weiss_ai/checkpoints/weiss-llm-qlora
export WEISS_REQUIRE_TRAINED_LLM=true
export WEISS_AI_API_KEY="replace-with-random-local-or-cloud-secret"
uvicorn weiss_ai.app:app --host 127.0.0.1 --port 8010
```

---

## 5. Verify in WEISS OS UI

1. Open `http://localhost:3000`.
2. Use the **AI Engine Selector** in the topbar, Assistant workspace, Chat widget, or **Settings** page to switch between **Gemini AI** and **WEISS AI**.
3. Open **Settings -> AI Engine & WEISS AI Diagnostics** to inspect:
   - LLM model name, backend, quantization, and `trained` vs `base` status
   - WEISS OCR Printed (`PaddleOCR`) and Handwritten (`TrOCR`) readiness
   - WEISS PDF Engine (`PyMuPDF` + `pdfplumber`) and Knowledge Vector Store (`BAAI/bge-small-en-v1.5` + `FAISS`) status
4. When WEISS AI is stopped, the UI displays **Unavailable** and never falls back to Gemini.
