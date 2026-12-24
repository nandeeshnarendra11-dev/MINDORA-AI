"""Prepare custom OCR datasets (PaddleOCR recognition format & TrOCR JSONL manifest)."""

from __future__ import annotations

import argparse
import json
from pathlib import Path


def build_ocr_manifests(images_dir: Path, labels_tsv: Path, output_dir: Path) -> dict[str, object]:
    """Converts a simple `<filename>\t<transcription>` label file into PaddleOCR + TrOCR splits."""
    if not labels_tsv.exists():
        raise FileNotFoundError(f"Labels file not found: {labels_tsv}")

    paddle_lines: list[str] = []
    trocr_records: list[dict[str, str]] = []

    for raw_line in labels_tsv.read_text(encoding="utf-8").splitlines():
        if not raw_line.strip() or "\t" not in raw_line:
            continue
        rel_img, text = raw_line.split("\t", 1)
        img_path = (images_dir / rel_img.strip()).resolve()
        label = text.strip()
        if not img_path.exists() or not label:
            continue
        paddle_lines.append(f"{img_path}\t{label}")
        trocr_records.append({"image_path": str(img_path), "text": label})

    output_dir.mkdir(parents=True, exist_ok=True)
    split = max(1, int(len(trocr_records) * 0.9)) if len(trocr_records) > 2 else len(trocr_records)

    paddle_train = output_dir / "paddle_rec_train.txt"
    paddle_val = output_dir / "paddle_rec_val.txt"
    trocr_train = output_dir / "trocr_train.jsonl"
    trocr_val = output_dir / "trocr_val.jsonl"

    paddle_train.write_text("\n".join(paddle_lines[:split]) + ("\n" if paddle_lines[:split] else ""), encoding="utf-8")
    paddle_val.write_text("\n".join(paddle_lines[split:]) + ("\n" if paddle_lines[split:] else ""), encoding="utf-8")
    trocr_train.write_text("\n".join(json.dumps(r) for r in trocr_records[:split]) + "\n", encoding="utf-8")
    trocr_val.write_text("\n".join(json.dumps(r) for r in trocr_records[split:]) + "\n", encoding="utf-8")

    return {
        "totalSamples": len(trocr_records),
        "trainSamples": len(trocr_records[:split]),
        "valSamples": len(trocr_records[split:]),
        "paddleTrain": str(paddle_train),
        "trocrTrain": str(trocr_train),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Prepare PaddleOCR & TrOCR datasets from image/label pairs.")
    parser.add_argument("--images-dir", type=Path, required=True)
    parser.add_argument("--labels-tsv", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, default=Path("weiss_ai/data/ocr_dataset"))
    args = parser.parse_args()
    print(json.dumps(build_ocr_manifests(args.images_dir, args.labels_tsv, args.output_dir), indent=2))


if __name__ == "__main__":
    main()
