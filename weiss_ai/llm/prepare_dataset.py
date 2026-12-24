"""Prepare and validate custom JSONL training datasets for WEISS LLM QLoRA fine-tuning."""

from __future__ import annotations

import argparse
import json
import random
from pathlib import Path
from typing import Any


STARTER_SAMPLES = [
    {
        "instruction": "Answer the student question using only the provided excerpt and return WEISS OS JSON.",
        "input": "[Operating Systems | Page 12] Virtual memory separates logical memory perceived by a process from physical RAM using page tables managed by the MMU.",
        "output": json.dumps(
            {
                "heading": "How Virtual Memory Works",
                "answer": [
                    "Virtual memory decouples a program's logical address space from physical RAM.",
                    "The Memory Management Unit (MMU) translates virtual addresses to physical frames using page tables.",
                ],
                "bullets": [
                    "Isolates process address spaces for safety.",
                    "Allows programs larger than physical RAM to execute via paging.",
                ],
                "sources": [
                    {
                        "doc": "Operating Systems",
                        "page": 12,
                        "snippet": "separates logical memory perceived by a process from physical RAM using page tables",
                    }
                ],
            }
        ),
    },
    {
        "instruction": "Generate concise study flashcards in JSON format from the provided notes.",
        "input": "[Machine Learning | Page 4] Regularization penalizes large model weights to reduce overfitting. L1 (Lasso) encourages sparsity; L2 (Ridge) shrinks weights smoothly toward zero.",
        "output": json.dumps(
            {
                "cards": [
                    {
                        "front": "Why is regularization used in machine learning?",
                        "back": "To penalize overly complex weights and reduce overfitting on training data.",
                    },
                    {
                        "front": "How does L1 regularization differ from L2 regularization?",
                        "back": "L1 (Lasso) drives some weights exactly to zero (sparsity), while L2 (Ridge) shrinks weights smoothly toward zero.",
                    },
                ]
            }
        ),
    },
]


def format_chat_record(sample: dict[str, Any]) -> dict[str, str]:
    instruction = str(sample.get("instruction", "")).strip()
    inp = str(sample.get("input", "")).strip()
    out = str(sample.get("output", "")).strip()
    prompt = f"{instruction}\n\n{inp}" if inp else instruction
    return {
        "prompt": prompt,
        "completion": out,
        "text": f"<|im_start|>system\nYou are WEISS AI, an academic study assistant.<|im_end|>\n<|im_start|>user\n{prompt}<|im_end|>\n<|im_start|>assistant\n{out}<|im_end|>",
    }


def prepare_dataset(
    *,
    input_jsonl: Path | None,
    output_dir: Path,
    val_ratio: float = 0.1,
    seed: int = 42,
) -> dict[str, Any]:
    records: list[dict[str, Any]] = []
    if input_jsonl and input_jsonl.exists():
        for line in input_jsonl.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            item = json.loads(line)
            if item.get("instruction") and item.get("output"):
                records.append(format_chat_record(item))
    else:
        records = [format_chat_record(item) for item in STARTER_SAMPLES]

    if not records:
        raise ValueError("No valid training records found (each record requires 'instruction' and 'output').")

    rng = random.Random(seed)
    rng.shuffle(records)

    val_count = max(1, int(len(records) * val_ratio)) if len(records) >= 5 else 0
    val_records = records[:val_count]
    train_records = records[val_count:] if val_count else records

    output_dir.mkdir(parents=True, exist_ok=True)
    train_path = output_dir / "train.jsonl"
    val_path = output_dir / "val.jsonl"

    train_path.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in train_records) + "\n", encoding="utf-8")
    val_path.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in val_records) + "\n", encoding="utf-8")

    return {
        "trainSamples": len(train_records),
        "valSamples": len(val_records),
        "trainPath": str(train_path),
        "valPath": str(val_path),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Prepare WEISS LLM instruction tuning dataset.")
    parser.add_argument("--input", type=Path, default=None, help="Path to custom raw JSONL dataset.")
    parser.add_argument("--output-dir", type=Path, default=Path("weiss_ai/data/llm_dataset"))
    parser.add_argument("--val-ratio", type=float, default=0.1)
    args = parser.parse_args()
    summary = prepare_dataset(input_jsonl=args.input, output_dir=args.output_dir, val_ratio=args.val_ratio)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
