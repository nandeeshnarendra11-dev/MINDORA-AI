# WEISS AI Model Training & Evaluation Guide

This guide covers preparing datasets, training **WEISS LLM** (4-bit QLoRA) and **WEISS Handwritten OCR** (TrOCR) on an **RTX 4050 (6 GB VRAM)**, and running reproducible evaluations.

> **Transparency Rule**: Until you execute these training scripts on your GPU and generate valid checkpoints (`training_manifest.json` with `"training_completed": true`), WEISS OS reports your models as `base-only` / `not_configured`.

---

## 1. WEISS LLM Fine-Tuning (PEFT / QLoRA 4-bit)

### Step 1 — Prepare Your Custom Dataset

Create a JSONL file where each line has `instruction`, `input`, and `output` (matching WEISS OS JSON responses or study explanations):

```json
{"instruction": "Answer using only the provided excerpt in WEISS OS JSON format.", "input": "[DBMS | Page 4] B+ Trees store all data pointers in leaf nodes linked sequentially.", "output": "{\"heading\":\"B+ Tree Leaf Structure\",\"answer\":[\"In a B+ Tree, all record pointers live in the leaf nodes, which are linked sequentially for fast range scans.\"],\"bullets\":[\"Internal nodes store routing keys only.\"],\"sources\":[{\"doc\":\"DBMS\",\"page\":4,\"snippet\":\"store all data pointers in leaf nodes linked sequentially\"}]}"}
```

Validate and split into `train.jsonl` / `val.jsonl`:

```bash
# Using your custom JSONL (omit --input to inspect starter format samples):
python -m weiss_ai.llm.prepare_dataset \
  --input path/to/your_study_dataset.jsonl \
  --output-dir weiss_ai/data/llm_dataset \
  --val-ratio 0.1
```

### Step 2 — Run 4-bit QLoRA Fine-Tuning (6 GB VRAM Safe Settings)

```bash
python -m weiss_ai.llm.train_lora \
  --base-model Qwen/Qwen2.5-3B-Instruct \
  --train-file weiss_ai/data/llm_dataset/train.jsonl \
  --output-dir weiss_ai/checkpoints/weiss-llm-qlora \
  --epochs 2 \
  --max-seq-length 1024 \
  --lora-r 16 \
  --lora-alpha 32 \
  --version qlora-v1
```

**Included VRAM protections in `train_lora.py`:**
- 4-bit NF4 double quantization (`BitsAndBytesConfig`)
- `per_device_train_batch_size=1` with `gradient_accumulation_steps=8`
- `gradient_checkpointing=True` and `optim="paged_adamw_8bit"`
- Writes `adapter_config.json`, `adapter_model.safetensors`, and `training_manifest.json`

### Step 3 — Evaluate Validation Loss & Perplexity

```bash
python -m weiss_ai.llm.evaluate_llm \
  --base-model Qwen/Qwen2.5-3B-Instruct \
  --adapter-dir weiss_ai/checkpoints/weiss-llm-qlora \
  --val-file weiss_ai/data/llm_dataset/val.jsonl
```

---

## 2. WEISS OCR — Printed vs. Handwritten Pipelines

WEISS OCR strictly separates **Printed OCR** (PaddleOCR `PP-OCRv4`) and **Handwritten OCR** (TrOCR `VisionEncoderDecoderModel`) because handwriting and typeset text have distinct visual characteristics.

### Step 1 — Prepare Image + Transcription Pairs

Create a TSV file `labels.tsv` (`<relative_image_filename>\t<ground_truth_text>`):

```text
note_line_01.png	Virtual memory maps logical pages to physical frames
note_line_02.png	Kirchhoff voltage law sum equals zero
```

Generate manifests for both PaddleOCR and TrOCR:

```bash
python -m weiss_ai.ocr.prepare_ocr_dataset \
  --images-dir path/to/ocr_images \
  --labels-tsv path/to/labels.tsv \
  --output-dir weiss_ai/data/ocr_dataset
```

### Step 2 — Fine-Tune Handwritten TrOCR

```bash
python -m weiss_ai.ocr.train_handwritten_trocr \
  --base-model microsoft/trocr-base-handwritten \
  --train-jsonl weiss_ai/data/ocr_dataset/trocr_train.jsonl \
  --output-dir weiss_ai/checkpoints/weiss-ocr-trocr \
  --epochs 3 \
  --batch-size 2
```

Once finished, `weiss_ai/checkpoints/weiss-ocr-trocr/training_manifest.json` is written and **WEISS Handwritten OCR** switches from `not_configured` to `ready` (`trained: true`).

### Step 3 — Evaluate OCR Accuracy (CER & WER)

Given a JSONL file of `{"reference": "...", "prediction": "..."}` predictions:

```bash
python -m weiss_ai.ocr.evaluate_ocr --eval-jsonl path/to/ocr_predictions.jsonl
```

Outputs sample count, **CER (Character Error Rate)**, **WER (Word Error Rate)**, character accuracy %, and word accuracy %.
