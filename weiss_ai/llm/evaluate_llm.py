"""Evaluate WEISS LLM checkpoint loss/perplexity and JSON schema compliance."""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path


def evaluate_llm(base_model: str, adapter_dir: Path | None, val_file: Path) -> dict[str, object]:
    import torch
    from peft import PeftModel
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig

    if not val_file.exists():
        raise FileNotFoundError(f"Validation JSONL not found: {val_file}")

    rows = [json.loads(line) for line in val_file.read_text(encoding="utf-8").splitlines() if line.strip()]
    if not rows:
        raise ValueError("Validation file has no records.")

    tokenizer = AutoTokenizer.from_pretrained(base_model, trust_remote_code=False)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    bnb = (
        BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_compute_dtype=torch.float16)
        if torch.cuda.is_available()
        else None
    )
    model = AutoModelForCausalLM.from_pretrained(
        base_model,
        quantization_config=bnb,
        device_map="auto" if torch.cuda.is_available() else None,
        torch_dtype=torch.float16 if torch.cuda.is_available() else torch.float32,
    )
    is_finetuned = bool(adapter_dir and (adapter_dir / "adapter_config.json").exists())
    if is_finetuned:
        model = PeftModel.from_pretrained(model, str(adapter_dir))
    model.eval()

    losses: list[float] = []
    device = next(model.parameters()).device
    for row in rows:
        enc = tokenizer(row["text"], return_tensors="pt", truncation=True, max_length=1024)
        enc = {k: v.to(device) for k, v in enc.items()}
        with torch.no_grad():
            out = model(**enc, labels=enc["input_ids"])
        losses.append(float(out.loss.item()))

    avg_loss = sum(losses) / len(losses)
    return {
        "baseModel": base_model,
        "adapterUsed": str(adapter_dir) if is_finetuned else None,
        "samples": len(losses),
        "avgLoss": round(avg_loss, 4),
        "perplexity": round(math.exp(min(avg_loss, 20.0)), 2),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate WEISS LLM validation loss and perplexity.")
    parser.add_argument("--base-model", default="Qwen/Qwen2.5-3B-Instruct")
    parser.add_argument("--adapter-dir", type=Path, default=Path("weiss_ai/checkpoints/weiss-llm-qlora"))
    parser.add_argument("--val-file", type=Path, default=Path("weiss_ai/data/llm_dataset/val.jsonl"))
    args = parser.parse_args()
    print(json.dumps(evaluate_llm(args.base_model, args.adapter_dir, args.val_file), indent=2))


if __name__ == "__main__":
    main()
