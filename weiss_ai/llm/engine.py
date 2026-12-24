"""WEISS LLM Engine - Local HuggingFace/PEFT QLoRA & Ollama inference with strict JSON schema outputs."""

from __future__ import annotations

import json
import re
from typing import Any

from ..config import WeissConfig, inspect_llm_checkpoint


class WeissLlmNotReadyError(RuntimeError):
    """Raised when the WEISS LLM runtime or required fine-tuned checkpoint is not ready."""


_LATEX_ESCAPES_RE = re.compile(
    r"(?<!\\)\\(?=(?:frac|forall|flat|theta|times|text|tan|tau|to|beta|bar|begin|binom|bot|rho|right|rangle|rceil|rfloor|nabla|neq|nu|not|notin)[A-Za-z]*)"
)
_INVALID_JSON_ESCAPE_RE = re.compile(r'(?<!\\)\\(?!(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))')


def _repair_json_text(candidate: str) -> str:
    # Fix invalid backslashes (e.g. \alpha, \sqrt, \[, \() and LaTeX escapes (\frac, \theta, \beta, \right, \nabla)
    repaired = _LATEX_ESCAPES_RE.sub(r"\\\\", candidate)
    repaired = _INVALID_JSON_ESCAPE_RE.sub(r"\\\\", repaired)
    # Remove trailing commas before closing object/array delimiters
    repaired = re.sub(r",\s*([}\]])", r"\1", repaired)
    return repaired


def _extract_json_object(raw_text: str) -> dict[str, Any]:
    text = (raw_text or "").strip()
    # Strip <think>...</think> blocks emitted by reasoning models
    text = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE).strip()

    fence_match = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, flags=re.IGNORECASE)
    if fence_match:
        fenced = fence_match.group(1).strip()
        if fenced.startswith("{"):
            text = fenced

    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)

    candidates = [text]
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        sliced = text[start : end + 1]
        if sliced != text:
            candidates.append(sliced)

    for candidate in candidates:
        for attempt in (candidate, _repair_json_text(candidate)):
            try:
                parsed = json.loads(attempt)
                if isinstance(parsed, dict):
                    return parsed
            except json.JSONDecodeError:
                pass
            # Retry with strict=False to tolerate unescaped control chars/newlines in string literals
            try:
                parsed = json.loads(attempt, strict=False)
                if isinstance(parsed, dict):
                    return parsed
            except json.JSONDecodeError:
                pass

    raise ValueError("WEISS LLM did not return a valid JSON object.")


class WeissLlmEngine:
    def __init__(self, cfg: WeissConfig):
        self.cfg = cfg
        self._hf_tokenizer = None
        self._hf_model = None

    def model_info(self) -> dict[str, Any]:
        ckpt = inspect_llm_checkpoint(self.cfg)
        if self.cfg.llm_backend == "ollama":
            name = f"MINDORA LLM ({self.cfg.ollama_model})"
            if ckpt["trained"]:
                name = f"MINDORA LLM Fine-tuned ({self.cfg.ollama_model})"
            return {
                "name": name,
                "backend": "ollama",
                "baseModel": self.cfg.ollama_model,
                "version": ckpt["version"] if ckpt["trained"] else "ollama-local",
                "quantization": "Q4_K_M",
                "trained": ckpt["trained"],
                "checkpointPath": ckpt["checkpointPath"],
                "status": "ready",
            }

        return {
            "name": "MINDORA LLM (Fine-tuned QLoRA)" if ckpt["trained"] else f"MINDORA LLM Base ({self.cfg.base_model_id})",
            "backend": "transformers",
            "baseModel": self.cfg.base_model_id,
            "version": ckpt["version"],
            "quantization": self.cfg.quantization,
            "trained": ckpt["trained"],
            "checkpointPath": ckpt["checkpointPath"],
            "status": "ready" if (ckpt["trained"] or not self.cfg.require_trained_llm) else "not_trained",
        }

    def health(self) -> dict[str, Any]:
        info = self.model_info()
        if self.cfg.llm_backend == "ollama":
            try:
                import httpx

                resp = httpx.get(f"{self.cfg.ollama_url}/api/tags", timeout=2.0)
                if resp.status_code != 200:
                    return {**info, "available": False, "status": "unavailable", "detail": "Ollama API returned error."}
                models = [m.get("name", "") for m in resp.json().get("models", [])]
                has_model = any(self.cfg.ollama_model.split(":")[0] in m for m in models)
                return {
                    **info,
                    "available": has_model,
                    "installedOllamaModels": models,
                    "status": "ready" if has_model else "model_not_pulled",
                    "detail": "" if has_model else f"Run `ollama pull {self.cfg.ollama_model}` first.",
                }
            except Exception as exc:
                return {
                    **info,
                    "available": False,
                    "status": "unavailable",
                    "detail": f"Cannot reach Ollama at {self.cfg.ollama_url}: {exc}",
                }

        # Transformers + PEFT backend
        try:
            import peft  # noqa: F401
            import torch
            import transformers  # noqa: F401

            ckpt = inspect_llm_checkpoint(self.cfg)
            if self.cfg.require_trained_llm and not ckpt["trained"]:
                return {
                    **info,
                    "available": False,
                    "status": "not_trained",
                    "detail": "WEISS_REQUIRE_TRAINED_LLM=true and no completed QLoRA checkpoint exists yet.",
                }
            return {
                **info,
                "available": True,
                "cudaAvailable": torch.cuda.is_available(),
                "gpuName": torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU",
            }
        except ImportError as exc:
            return {
                **info,
                "available": False,
                "status": "missing_dependencies",
                "detail": f"Missing PyTorch/Transformers/PEFT dependency: {exc}",
            }

    def _load_transformers_model(self):
        if self._hf_model is not None and self._hf_tokenizer is not None:
            return self._hf_tokenizer, self._hf_model

        ckpt = inspect_llm_checkpoint(self.cfg)
        if self.cfg.require_trained_llm and not ckpt["trained"]:
            raise WeissLlmNotReadyError(
                "MINDORA LLM fine-tuned checkpoint has not been trained yet. Run weiss_ai/llm/train_lora.py first."
            )

        import torch
        from peft import PeftModel
        from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig

        bnb_config = None
        if self.cfg.quantization.startswith("4bit") and torch.cuda.is_available():
            bnb_config = BitsAndBytesConfig(
                load_in_4bit=True,
                bnb_4bit_quant_type="nf4",
                bnb_4bit_use_double_quant=True,
                bnb_4bit_compute_dtype=torch.float16,
            )

        tokenizer = AutoTokenizer.from_pretrained(self.cfg.base_model_id, trust_remote_code=False)
        if tokenizer.pad_token is None:
            tokenizer.pad_token = tokenizer.eos_token

        model_kwargs: dict[str, Any] = {
            "device_map": "auto" if torch.cuda.is_available() else None,
            "torch_dtype": torch.float16 if torch.cuda.is_available() else torch.float32,
        }
        if bnb_config is not None:
            model_kwargs["quantization_config"] = bnb_config

        base = AutoModelForCausalLM.from_pretrained(self.cfg.base_model_id, **model_kwargs)
        if ckpt["trained"]:
            model = PeftModel.from_pretrained(base, str(self.cfg.adapter_dir))
        else:
            model = base
        model.eval()

        self._hf_tokenizer = tokenizer
        self._hf_model = model
        return tokenizer, model

    def generate_text(self, *, system_prompt: str, user_prompt: str, force_json: bool = False) -> str:
        if self.cfg.llm_backend == "ollama":
            return self._call_ollama(system_prompt, user_prompt, force_json=force_json)
        return self._call_transformers(system_prompt, user_prompt)

    def generate_json(self, *, system_prompt: str, user_prompt: str) -> dict[str, Any]:
        raw = self.generate_text(system_prompt=system_prompt, user_prompt=user_prompt, force_json=True)
        try:
            return _extract_json_object(raw)
        except ValueError:
            repair_prompt = (
                f"{user_prompt}\n\n"
                "IMPORTANT: Reply with ONE single valid JSON object only. "
                "Escape any LaTeX backslashes as \\\\. Do not include markdown fences or commentary."
            )
            retry_raw = self.generate_text(system_prompt=system_prompt, user_prompt=repair_prompt, force_json=True)
            return _extract_json_object(retry_raw)

    def _call_ollama(self, system_prompt: str, user_prompt: str, *, force_json: bool = True) -> str:
        payload: dict[str, Any] = {
            "model": self.cfg.ollama_model,
            "stream": False,
            "options": {
                "temperature": 0.2,
                "num_predict": self.cfg.max_new_tokens,
                "num_ctx": 8192,
            },
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
        }
        if force_json:
            payload["format"] = "json"
        try:
            import httpx

            resp = httpx.post(f"{self.cfg.ollama_url}/api/chat", json=payload, timeout=160.0)
        except Exception as exc:
            raise WeissLlmNotReadyError(
                f"Local Ollama server is not reachable at {self.cfg.ollama_url}. Start Ollama or switch WEISS_LLM_BACKEND=transformers."
            ) from exc
        if resp.status_code >= 400:
            raise WeissLlmNotReadyError(f"Ollama returned HTTP {resp.status_code}: {resp.text}")
        return resp.json().get("message", {}).get("content", "")

    def _call_transformers(self, system_prompt: str, user_prompt: str) -> str:
        import torch

        tokenizer, model = self._load_transformers_model()
        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ]
        if hasattr(tokenizer, "apply_chat_template"):
            prompt_text = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
        else:
            prompt_text = f"System: {system_prompt}\n\nUser: {user_prompt}\n\nAssistant:"

        inputs = tokenizer(prompt_text, return_tensors="pt", truncation=True, max_length=4096)
        device = next(model.parameters()).device
        inputs = {k: v.to(device) for k, v in inputs.items()}

        with torch.no_grad():
            output_ids = model.generate(
                **inputs,
                max_new_tokens=self.cfg.max_new_tokens,
                do_sample=False,
                pad_token_id=tokenizer.pad_token_id,
            )
        new_tokens = output_ids[0][inputs["input_ids"].shape[1] :]
        return tokenizer.decode(new_tokens, skip_special_tokens=True)


def _coerce_str_list(raw: Any) -> list[str]:
    if isinstance(raw, list):
        out: list[str] = []
        for item in raw:
            if isinstance(item, dict):
                txt = str(item.get("text") or item.get("point") or item.get("label") or item.get("name") or "").strip()
            else:
                txt = str(item or "").strip()
            if txt:
                out.append(txt)
        return out
    if isinstance(raw, str) and raw.strip():
        return [line.strip("-• ").strip() for line in raw.splitlines() if line.strip()]
    return []


def normalize_studio_payload(tool_type: str, title: str, parsed: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(parsed, dict):
        parsed = {}

    if tool_type in ("summary", "notes", "report"):
        raw_sections = parsed.get("sections") or parsed.get("topics") or []
        sections = []
        if isinstance(raw_sections, list):
            for idx, s in enumerate(raw_sections):
                if isinstance(s, dict):
                    heading = str(s.get("heading") or s.get("title") or s.get("name") or f"Section {idx + 1}").strip()
                    items = _coerce_str_list(s.get("items") or s.get("points") or s.get("bullets") or s.get("content"))
                    if heading or items:
                        sections.append({"heading": heading, "items": items})
                elif isinstance(s, str) and s.strip():
                    sections.append({"heading": f"Section {idx + 1}", "items": [s.strip()]})
        if not sections and (parsed.get("heading") or parsed.get("items") or parsed.get("answer")):
            sections = [{
                "heading": str(parsed.get("heading") or title),
                "items": _coerce_str_list(parsed.get("items") or parsed.get("answer")),
            }]
        return {"sections": sections}

    if tool_type == "table":
        raw_rows = parsed.get("rows") or parsed.get("entries") or []
        rows = []
        if isinstance(raw_rows, list):
            for r in raw_rows:
                if not isinstance(r, dict):
                    continue
                term = str(r.get("term") or r.get("concept") or r.get("name") or "").strip()
                defn = str(r.get("definition") or r.get("meaning") or r.get("description") or "").strip()
                if term or defn:
                    rows.append({
                        "term": term or "Term",
                        "definition": defn,
                        "source": str(r.get("source") or title),
                        "page": str(r.get("page") or "1"),
                    })
        return {"rows": rows}

    if tool_type == "mindmap":
        raw_branches = parsed.get("branches") or parsed.get("nodes") or []
        branches = []
        if isinstance(raw_branches, list):
            for idx, b in enumerate(raw_branches):
                if isinstance(b, dict):
                    label = str(b.get("label") or b.get("topic") or b.get("title") or b.get("name") or f"Branch {idx + 1}").strip()
                    children = _coerce_str_list(b.get("children") or b.get("subtopics") or b.get("items") or b.get("points"))
                    if label:
                        branches.append({"label": label, "children": children})
                elif isinstance(b, str) and b.strip():
                    branches.append({"label": b.strip(), "children": []})
        return {
            "center": str(parsed.get("center") or parsed.get("title") or title).strip() or title,
            "branches": branches,
        }

    if tool_type == "slides":
        raw_slides = parsed.get("slides") or []
        slides = []
        if isinstance(raw_slides, list):
            for idx, sl in enumerate(raw_slides):
                if not isinstance(sl, dict):
                    continue
                stitle = str(sl.get("title") or sl.get("heading") or f"Slide {idx + 1}").strip()
                bullets = _coerce_str_list(sl.get("bullets") or sl.get("points") or sl.get("items") or sl.get("content"))
                if stitle or bullets:
                    slides.append({"title": stitle, "bullets": bullets})
        return {"slides": slides}

    if tool_type == "audio":
        raw_script = parsed.get("script") or parsed.get("dialogue") or parsed.get("lines") or []
        script: list[str] = []
        if isinstance(raw_script, list):
            for line in raw_script:
                if isinstance(line, dict):
                    speaker = str(line.get("speaker") or line.get("host") or "").strip()
                    text = str(line.get("text") or line.get("line") or line.get("content") or "").strip()
                    if text:
                        script.append(f"{speaker}: {text}" if speaker and not text.startswith(speaker) else text)
                elif str(line or "").strip():
                    script.append(str(line).strip())
        elif isinstance(raw_script, str) and raw_script.strip():
            script = [ln.strip() for ln in raw_script.splitlines() if ln.strip()]
        return {"script": script}

    if tool_type == "video":
        raw_scenes = parsed.get("scenes") or []
        scenes = []
        if isinstance(raw_scenes, list):
            for idx, sc in enumerate(raw_scenes):
                if not isinstance(sc, dict):
                    continue
                stitle = str(sc.get("title") or sc.get("heading") or f"Scene {idx + 1}").strip()
                narration = str(sc.get("narration") or sc.get("voiceover") or sc.get("script") or "").strip()
                visual_cue = str(sc.get("visualCue") or sc.get("visual") or stitle).strip()
                key_points = _coerce_str_list(sc.get("keyPoints") or sc.get("points") or sc.get("bullets"))
                if stitle or narration or key_points:
                    scenes.append({
                        "title": stitle,
                        "narration": narration or ". ".join(key_points),
                        "visualCue": visual_cue,
                        "keyPoints": key_points,
                    })
        return {
            "title": str(parsed.get("title") or title).strip() or title,
            "durationLabel": str(parsed.get("durationLabel") or "Study overview").strip(),
            "scenes": scenes,
        }

    if tool_type == "infographic":
        stats = []
        for st in (parsed.get("stats") or []):
            if isinstance(st, dict):
                lbl = str(st.get("label") or st.get("title") or "").strip()
                val = str(st.get("value") or st.get("metric") or "").strip()
                if lbl or val:
                    stats.append({"label": lbl or "Highlight", "value": val or "-"})
        pillars = []
        for idx, pl in enumerate(parsed.get("pillars") or []):
            if isinstance(pl, dict):
                ptitle = str(pl.get("title") or pl.get("heading") or f"Pillar {idx + 1}").strip()
                summary = str(pl.get("summary") or pl.get("description") or "").strip()
                points = _coerce_str_list(pl.get("points") or pl.get("bullets") or pl.get("items"))
                if ptitle or summary or points:
                    pillars.append({"title": ptitle, "summary": summary, "points": points})
        return {
            "title": str(parsed.get("title") or title).strip() or title,
            "subtitle": str(parsed.get("subtitle") or "").strip(),
            "stats": stats,
            "pillars": pillars,
            "takeaway": str(parsed.get("takeaway") or "").strip(),
        }

    if tool_type == "flashcards":
        raw_cards = parsed.get("cards") or parsed.get("flashcards") or []
        cards = []
        if isinstance(raw_cards, list):
            for c in raw_cards:
                if not isinstance(c, dict):
                    continue
                front = str(c.get("front") or c.get("question") or c.get("term") or c.get("prompt") or "").strip()
                back = str(c.get("back") or c.get("answer") or c.get("definition") or c.get("explanation") or "").strip()
                if front and back:
                    cards.append({"front": front, "back": back})
        return {"cards": cards}

    return parsed


def normalize_chat_diagram(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    raw_nodes = raw.get("nodes") or raw.get("steps") or []
    if not isinstance(raw_nodes, list):
        return None

    valid_types = {"flowchart", "hierarchy", "cycle", "architecture"}
    valid_kinds = {"start", "process", "decision", "end"}
    nodes: list[dict[str, str]] = []
    seen_ids: set[str] = set()

    for idx, item in enumerate(raw_nodes):
        if len(nodes) >= 12:
            break
        if isinstance(item, str):
            label = item.strip()
            if not label:
                continue
            nid = f"n{len(nodes) + 1}"
            seen_ids.add(nid)
            nodes.append({"id": nid, "label": label[:80], "kind": "start" if len(nodes) == 0 else "process"})
            continue
        if not isinstance(item, dict):
            continue
        label = str(item.get("label") or item.get("title") or item.get("name") or item.get("text") or "").strip()
        if not label:
            continue
        nid = str(item.get("id") or f"n{idx + 1}").strip() or f"n{idx + 1}"
        if nid in seen_ids:
            nid = f"{nid}_{idx + 1}"
        seen_ids.add(nid)
        kind = str(item.get("kind") or item.get("type") or "process").strip().lower()
        if kind not in valid_kinds:
            kind = "process"
        nodes.append({"id": nid, "label": label[:80], "kind": kind})

    if len(nodes) < 2:
        return None

    edges: list[dict[str, str]] = []
    raw_edges = raw.get("edges") or raw.get("links") or []
    if isinstance(raw_edges, list):
        for edge in raw_edges:
            if not isinstance(edge, dict):
                continue
            src = str(edge.get("from") or edge.get("source") or "").strip()
            dst = str(edge.get("to") or edge.get("target") or "").strip()
            if not src or not dst or src == dst or src not in seen_ids or dst not in seen_ids:
                continue
            edges.append({
                "from": src,
                "to": dst,
                "label": str(edge.get("label") or edge.get("condition") or "").strip()[:32],
            })

    if not edges:
        for i in range(len(nodes) - 1):
            edges.append({"from": nodes[i]["id"], "to": nodes[i + 1]["id"], "label": ""})

    diag_type = str(raw.get("type") or "flowchart").strip().lower()
    if diag_type not in valid_types:
        diag_type = "flowchart"
    title = str(raw.get("title") or diag_type.capitalize()).strip()[:80] or "Flowchart"
    return {"title": title, "type": diag_type, "nodes": nodes, "edges": edges}


def synthesize_diagram_from_chat(title: str, bullets: list[str], answer: list[str]) -> dict[str, Any] | None:
    """Fallback sequential flowchart builder when user requested a diagram and small local LLM returned prose/bullets only."""
    items = [str(b).strip("-•0123456789. ").strip() for b in (bullets or []) if str(b).strip()]
    if len(items) < 2:
        sentences: list[str] = []
        for para in answer or []:
            for part in re.split(r"(?<=[.!?])\s+|\n+", str(para)):
                clean = part.strip("-•0123456789. ").strip()
                if len(clean) >= 8:
                    sentences.append(clean)
        items = sentences[:6]
    if len(items) < 2:
        return None
    items = items[:6]
    nodes = []
    for idx, text in enumerate(items):
        short = text[:52].rstrip(".,;:")
        kind = "start" if idx == 0 else ("end" if idx == len(items) - 1 else "process")
        nodes.append({"id": f"n{idx + 1}", "label": short, "kind": kind})
    edges = [{"from": f"n{i + 1}", "to": f"n{i + 2}", "label": ""} for i in range(len(nodes) - 1)]
    return {"title": title[:60] or "Flowchart", "type": "flowchart", "nodes": nodes, "edges": edges}


