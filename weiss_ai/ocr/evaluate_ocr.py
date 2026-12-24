"""Evaluate WEISS OCR accuracy using Character Error Rate (CER) and Word Error Rate (WER)."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Iterable


def _edit_distance(seq_a: list[str], seq_b: list[str]) -> int:
    if not seq_a:
        return len(seq_b)
    if not seq_b:
        return len(seq_a)
    prev = list(range(len(seq_b) + 1))
    for i, a in enumerate(seq_a, start=1):
        curr = [i]
        for j, b in enumerate(seq_b, start=1):
            cost = 0 if a == b else 1
            curr.append(min(curr[-1] + 1, prev[j] + 1, prev[j - 1] + cost))
        prev = curr
    return prev[-1]


def compute_cer(reference: str, hypothesis: str) -> float:
    ref_chars = list(reference)
    hyp_chars = list(hypothesis)
    if not ref_chars:
        return 0.0 if not hyp_chars else 1.0
    return _edit_distance(ref_chars, hyp_chars) / len(ref_chars)


def compute_wer(reference: str, hypothesis: str) -> float:
    ref_words = reference.split()
    hyp_words = hypothesis.split()
    if not ref_words:
        return 0.0 if not hyp_words else 1.0
    return _edit_distance(ref_words, hyp_words) / len(ref_words)


def evaluate_pairs(pairs: Iterable[tuple[str, str]]) -> dict[str, float | int]:
    total_char_edits = 0
    total_ref_chars = 0
    total_word_edits = 0
    total_ref_words = 0
    count = 0

    for ref, hyp in pairs:
        count += 1
        ref_c, hyp_c = list(ref), list(hyp)
        total_char_edits += _edit_distance(ref_c, hyp_c)
        total_ref_chars += len(ref_c)

        ref_w, hyp_w = ref.split(), hyp.split()
        total_word_edits += _edit_distance(ref_w, hyp_w)
        total_ref_words += len(ref_w)

    cer = (total_char_edits / total_ref_chars) if total_ref_chars else 0.0
    wer = (total_word_edits / total_ref_words) if total_ref_words else 0.0
    return {
        "samples": count,
        "cer": round(cer, 4),
        "wer": round(wer, 4),
        "charAccuracyPct": round(max(0.0, 1.0 - cer) * 100.0, 2),
        "wordAccuracyPct": round(max(0.0, 1.0 - wer) * 100.0, 2),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate OCR CER and WER from a JSONL file of {reference, prediction}.")
    parser.add_argument("--eval-jsonl", type=Path, required=True)
    args = parser.parse_args()
    rows = [json.loads(line) for line in args.eval_jsonl.read_text(encoding="utf-8").splitlines() if line.strip()]
    pairs = [(str(r.get("reference", "")), str(r.get("prediction", ""))) for r in rows]
    print(json.dumps(evaluate_pairs(pairs), indent=2))


if __name__ == "__main__":
    main()
