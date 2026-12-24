"""QLoRA 4-bit fine-tuning script for WEISS LLM, sized for NVIDIA RTX 4050 (6 GB VRAM)."""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path


def check_vram() -> None:
    import torch

    if not torch.cuda.is_available():
        print("WARNING: CUDA GPU not detected. 4-bit QLoRA training requires a CUDA GPU (e.g., RTX 4050 6GB).")
        return
    props = torch.cuda.get_device_properties(0)
    total_gb = props.total_memory / (1024**3)
    print(f"Detected GPU: {props.name} ({total_gb:.2f} GB VRAM)")
    if total_gb < 5.5:
        print("NOTE: GPU has < 5.5 GB VRAM; keep max_seq_length <= 768 and batch_size = 1.")


def train_qlora(
    *,
    base_model: str,
    train_file: Path,
    output_dir: Path,
    epochs: int,
    max_seq_length: int,
    lora_r: int,
    lora_alpha: int,
    learning_rate: float,
    model_version: str,
) -> None:
    import torch
    from datasets import load_dataset
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
    from transformers import (
        AutoModelForCausalLM,
        AutoTokenizer,
        BitsAndBytesConfig,
        DataCollatorForLanguageModeling,
        Trainer,
        TrainingArguments,
    )

    if not train_file.exists():
        raise FileNotFoundError(f"Training dataset not found: {train_file}. Run prepare_dataset.py first.")

    check_vram()

    bnb_config = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_use_double_quant=True,
        bnb_4bit_compute_dtype=torch.float16,
    )

    tokenizer = AutoTokenizer.from_pretrained(base_model, trust_remote_code=False)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    model = AutoModelForCausalLM.from_pretrained(
        base_model,
        quantization_config=bnb_config,
        device_map="auto",
        torch_dtype=torch.float16,
    )
    model.config.use_cache = False
    model = prepare_model_for_kbit_training(model)

    lora_config = LoraConfig(
        r=lora_r,
        lora_alpha=lora_alpha,
        lora_dropout=0.05,
        bias="none",
        task_type="CAUSAL_LM",
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
    )
    model = get_peft_model(model, lora_config)
    model.print_trainable_parameters()

    ds = load_dataset("json", data_files={"train": str(train_file)})["train"]

    def tokenize_fn(batch):
        return tokenizer(
            batch["text"],
            truncation=True,
            max_length=max_seq_length,
            padding="max_length",
        )

    tokenized = ds.map(tokenize_fn, batched=True, remove_columns=ds.column_names)
    output_dir.mkdir(parents=True, exist_ok=True)

    args = TrainingArguments(
        output_dir=str(output_dir),
        num_train_epochs=epochs,
        per_device_train_batch_size=1,
        gradient_accumulation_steps=8,
        learning_rate=learning_rate,
        fp16=torch.cuda.is_available(),
        logging_steps=5,
        save_strategy="epoch",
        optim="paged_adamw_8bit",
        gradient_checkpointing=True,
        warmup_ratio=0.05,
        lr_scheduler_type="cosine",
        report_to="none",
    )

    trainer = Trainer(
        model=model,
        args=args,
        train_dataset=tokenized,
        data_collator=DataCollatorForLanguageModeling(tokenizer=tokenizer, mlm=False),
    )

    train_result = trainer.train()
    model.save_pretrained(str(output_dir))
    tokenizer.save_pretrained(str(output_dir))

    manifest = {
        "training_completed": True,
        "base_model": base_model,
        "model_version": model_version,
        "quantization": "4bit-nf4-qlora",
        "lora_r": lora_r,
        "lora_alpha": lora_alpha,
        "max_seq_length": max_seq_length,
        "dataset_path": str(train_file),
        "train_samples": len(ds),
        "train_loss": float(train_result.training_loss),
        "completed_at": datetime.now(timezone.utc).isoformat(),
    }
    (output_dir / "training_manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"Saved fine-tuned WEISS LLM checkpoint to {output_dir}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Fine-tune WEISS LLM with 4-bit QLoRA (RTX 4050 6GB safe defaults).")
    parser.add_argument("--base-model", default="Qwen/Qwen2.5-3B-Instruct")
    parser.add_argument("--train-file", type=Path, default=Path("weiss_ai/data/llm_dataset/train.jsonl"))
    parser.add_argument("--output-dir", type=Path, default=Path("weiss_ai/checkpoints/weiss-llm-qlora"))
    parser.add_argument("--epochs", type=int, default=2)
    parser.add_argument("--max-seq-length", type=int, default=1024)
    parser.add_argument("--lora-r", type=int, default=16)
    parser.add_argument("--lora-alpha", type=int, default=32)
    parser.add_argument("--lr", type=float, default=2e-4)
    parser.add_argument("--version", default="qlora-v1")
    args = parser.parse_args()

    train_qlora(
        base_model=args.base_model,
        train_file=args.train_file,
        output_dir=args.output_dir,
        epochs=args.epochs,
        max_seq_length=args.max_seq_length,
        lora_r=args.lora_r,
        lora_alpha=args.lora_alpha,
        learning_rate=args.lr,
        model_version=args.version,
    )


if __name__ == "__main__":
    main()
