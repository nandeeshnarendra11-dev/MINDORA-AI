"""Fine-tune TrOCR for handwritten document recognition (RTX 4050 6 GB VRAM safe defaults)."""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path


def train_handwritten_trocr(
    *,
    base_model: str,
    train_jsonl: Path,
    output_dir: Path,
    epochs: int,
    batch_size: int,
    learning_rate: float,
) -> None:
    import torch
    from PIL import Image
    from torch.utils.data import Dataset
    from transformers import (
        Seq2SeqTrainer,
        Seq2SeqTrainingArguments,
        TrOCRProcessor,
        VisionEncoderDecoderModel,
        default_data_collator,
    )

    if not train_jsonl.exists():
        raise FileNotFoundError(f"Training manifest not found: {train_jsonl}. Run prepare_ocr_dataset.py first.")

    records = [json.loads(line) for line in train_jsonl.read_text(encoding="utf-8").splitlines() if line.strip()]
    if not records:
        raise ValueError("No records found in OCR training manifest.")

    processor = TrOCRProcessor.from_pretrained(base_model)
    model = VisionEncoderDecoderModel.from_pretrained(base_model)
    model.config.decoder_start_token_id = processor.tokenizer.cls_token_id
    model.config.pad_token_id = processor.tokenizer.pad_token_id
    model.config.vocab_size = model.config.decoder.vocab_size

    class HandwritingDataset(Dataset):
        def __init__(self, items):
            self.items = items

        def __len__(self):
            return len(self.items)

        def __getitem__(self, idx):
            item = self.items[idx]
            img = Image.open(item["image_path"]).convert("RGB")
            pixel_values = processor(img, return_tensors="pt").pixel_values.squeeze(0)
            labels = processor.tokenizer(
                item["text"], padding="max_length", max_length=128, truncation=True
            ).input_ids
            labels = [lbl if lbl != processor.tokenizer.pad_token_id else -100 for lbl in labels]
            return {"pixel_values": pixel_values, "labels": torch.tensor(labels, dtype=torch.long)}

    dataset = HandwritingDataset(records)
    output_dir.mkdir(parents=True, exist_ok=True)

    args = Seq2SeqTrainingArguments(
        output_dir=str(output_dir),
        num_train_epochs=epochs,
        per_device_train_batch_size=batch_size,
        gradient_accumulation_steps=4,
        learning_rate=learning_rate,
        fp16=torch.cuda.is_available(),
        save_strategy="epoch",
        logging_steps=10,
        report_to="none",
    )

    trainer = Seq2SeqTrainer(
        model=model,
        args=args,
        train_dataset=dataset,
        data_collator=default_data_collator,
    )
    result = trainer.train()
    model.save_pretrained(str(output_dir))
    processor.save_pretrained(str(output_dir))

    manifest = {
        "training_completed": True,
        "base_model": base_model,
        "train_samples": len(records),
        "train_loss": float(result.training_loss),
        "completed_at": datetime.now(timezone.utc).isoformat(),
    }
    (output_dir / "training_manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"Saved fine-tuned handwritten OCR model to {output_dir}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Fine-tune WEISS Handwritten OCR (TrOCR).")
    parser.add_argument("--base-model", default="microsoft/trocr-base-handwritten")
    parser.add_argument("--train-jsonl", type=Path, default=Path("weiss_ai/data/ocr_dataset/trocr_train.jsonl"))
    parser.add_argument("--output-dir", type=Path, default=Path("weiss_ai/checkpoints/weiss-ocr-trocr"))
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--batch-size", type=int, default=2)
    parser.add_argument("--lr", type=float, default=4e-5)
    args = parser.parse_args()
    train_handwritten_trocr(
        base_model=args.base_model,
        train_jsonl=args.train_jsonl,
        output_dir=args.output_dir,
        epochs=args.epochs,
        batch_size=args.batch_size,
        learning_rate=args.lr,
    )


if __name__ == "__main__":
    main()
