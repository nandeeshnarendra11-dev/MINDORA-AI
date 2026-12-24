"""WEISS AI FastAPI Backend - Independent local & cloud GPU AI server for WEISS OS."""

from __future__ import annotations

import base64
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

from .config import load_config
from .knowledge.engine import WeissKnowledgeEngine
from .llm.engine import (
    WeissLlmEngine,
    WeissLlmNotReadyError,
    normalize_chat_diagram,
    normalize_studio_payload as _normalize_studio_payload,
    synthesize_diagram_from_chat,
)
from .ocr.engine import OcrNotConfiguredError, WeissOcrEngine
from .pdf_engine.processor import PdfProcessingError, WeissPdfEngine

cfg = load_config()
ocr_engine = WeissOcrEngine(cfg)
pdf_engine = WeissPdfEngine(cfg, ocr_engine)
knowledge_engine = WeissKnowledgeEngine(cfg)
llm_engine = WeissLlmEngine(cfg)

app = FastAPI(title="WEISS AI Backend", version="0.1.0")


def verify_api_key(authorization: str | None = Header(default=None)) -> None:
    if not cfg.api_key:
        return
    expected = f"Bearer {cfg.api_key}"
    if not authorization or not secrets.compare_digest(authorization.strip(), expected):
        raise HTTPException(status_code=401, detail="Invalid or missing WEISS_AI_API_KEY Bearer token.")


class PagePayload(BaseModel):
    page: int = 1
    text: str = ""
    headings: list[str] = Field(default_factory=list)


class SourcePayload(BaseModel):
    id: str | None = None
    title: str
    subject: str | None = None
    tags: list[str] = Field(default_factory=list)
    source: str | None = None
    pages: list[PagePayload] | None = None


class ChatRequest(BaseModel):
    question: str
    history: list[dict[str, Any]] = Field(default_factory=list)
    sources: list[SourcePayload] = Field(default_factory=list)
    mode: str = "notebook"


class TopicsRequest(BaseModel):
    docTitle: str = "Document"
    pages: list[PagePayload] = Field(default_factory=list)


class QuizRequest(BaseModel):
    docTitle: str = "Document"
    subject: str | None = None
    tags: list[str] = Field(default_factory=list)
    pages: list[PagePayload] = Field(default_factory=list)
    format: str | None = None
    language: str = "English"
    length: str = "Default"
    difficulty: str = ""
    focus: str = ""


class StudioRequest(BaseModel):
    type: str
    title: str = "Study Notes"
    entries: list[SourcePayload] = Field(default_factory=list)
    format: str | None = None
    language: str = "English"
    length: str = "Default"
    difficulty: str = ""
    focus: str = ""


class TtsRequest(BaseModel):
    text: str
    voice: str = "Kore"
    style: str = ""
    language: str = "English"


class ProcessPdfRequest(BaseModel):
    docId: str
    docTitle: str = "Uploaded.pdf"
    pdfBase64: str
    useOcrForScanned: bool = True
    handwritten: bool = False
    indexKnowledge: bool = True


class OcrRequest(BaseModel):
    imageBase64: str
    mode: str = "printed"  # "printed" | "handwritten"
    pageNumber: int = 1


class KnowledgeIndexRequest(BaseModel):
    docId: str
    docTitle: str
    subject: str | None = None
    tags: list[str] = Field(default_factory=list)
    pages: list[PagePayload]


class KnowledgeQueryRequest(BaseModel):
    query: str
    docIds: list[str] | None = None
    topK: int = 6


def _build_inline_context(sources: list[SourcePayload], max_chars: int = 16000) -> tuple[str, bool]:
    remaining = max_chars
    has_pdf_text = False
    blocks: list[str] = []
    for src in sources:
        header = f"=== SOURCE: {src.title} ==="
        if src.pages:
            has_pdf_text = True
            lines = [header]
            for p in src.pages:
                clean = " ".join((p.text or "").split())
                if not clean:
                    continue
                entry = f"[Page {p.page}] {clean}"
                if len(entry) > remaining:
                    if remaining > 200:
                        lines.append(entry[:remaining] + "...")
                        remaining = 0
                    break
                lines.append(entry)
                remaining -= len(entry)
            blocks.append("\n".join(lines))
        else:
            tags = ", ".join(src.tags) if src.tags else "No extracted PDF text"
            blocks.append(f"{header}\nTopics: {tags}")
        if remaining <= 0:
            break
    return "\n\n".join(blocks), has_pdf_text


@app.get("/health")
def health():
    llm_health = llm_engine.health()
    return {
        "service": "weiss-ai",
        "status": "ok" if llm_health.get("available") else "degraded",
        "running": True,
        "model": llm_health,
        "capabilities": {
            "llm": llm_health,
            "ocrPrinted": ocr_engine.printed_status(),
            "ocrHandwritten": ocr_engine.handwritten_status(),
            "ocrEquations": ocr_engine.equation_status(),
            "pdfEngine": pdf_engine.status(),
            "knowledgeEngine": knowledge_engine.status(),
        },
    }


@app.post("/pdf/process", dependencies=[Depends(verify_api_key)])
def process_pdf(req: ProcessPdfRequest):
    try:
        result = pdf_engine.process_base64_pdf(
            req.pdfBase64,
            doc_id=req.docId,
            doc_title=req.docTitle,
            use_ocr_for_scanned=req.useOcrForScanned,
            handwritten=req.handwritten,
        )
        index_stats = None
        if req.indexKnowledge:
            try:
                index_stats = knowledge_engine.index_document(
                    doc_id=req.docId,
                    doc_title=req.docTitle,
                    pages=result["pages"],
                )
            except Exception as idx_err:
                result["warnings"].append(f"Knowledge indexing skipped: {idx_err}")
        return {**result, "knowledgeIndex": index_stats}
    except PdfProcessingError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/ocr/extract", dependencies=[Depends(verify_api_key)])
def ocr_extract(req: OcrRequest):
    try:
        if req.mode == "equation":
            return ocr_engine.extract_equation(image_base64=req.imageBase64, page_number=req.pageNumber)
        if req.mode == "handwritten":
            return ocr_engine.extract_handwritten(image_base64=req.imageBase64, page_number=req.pageNumber)
        return ocr_engine.extract_printed(image_base64=req.imageBase64, page_number=req.pageNumber)
    except OcrNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/knowledge/index", dependencies=[Depends(verify_api_key)])
def knowledge_index(req: KnowledgeIndexRequest):
    try:
        return knowledge_engine.index_document(
            doc_id=req.docId,
            doc_title=req.docTitle,
            subject=req.subject,
            tags=req.tags,
            pages=[p.model_dump() for p in req.pages],
        )
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@app.post("/knowledge/query", dependencies=[Depends(verify_api_key)])
def knowledge_query(req: KnowledgeQueryRequest):
    try:
        return knowledge_engine.retrieve(req.query, doc_ids=req.docIds, top_k=req.topK)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


def _format_history(history: list[dict[str, Any]]) -> str:
    lines: list[str] = []
    for item in (history or [])[-6:]:
        role = "User" if item.get("role") == "user" else "Assistant"
        content = str(item.get("content") or "").strip()
        if content:
            lines.append(f"{role}: {content[:900]}")
    return f"Recent conversation:\n" + "\n".join(lines) + "\n\n" if lines else ""


def _prose_to_chat_payload(raw_text: str, *, heading: str = "MINDORA AI Answer") -> dict[str, Any]:
    paragraphs = [p.strip() for p in (raw_text or "").split("\n\n") if p.strip()]
    if not paragraphs:
        paragraphs = ["I could not generate a complete answer for that question. Please try rephrasing."]
    return {
        "heading": heading,
        "answer": paragraphs[:6],
        "bullets": [],
        "sources": [],
    }


def _wants_diagram(question: str) -> bool:
    low = (question or "").lower()
    return any(
        kw in low
        for kw in (
            "diagram",
            "flowchart",
            "flow chart",
            "workflow",
            "pipeline",
            "architecture",
            "lifecycle",
            "life cycle",
            "block diagram",
            "state machine",
            "step by step",
            "step-by-step",
            "visual",
        )
    )


def _normalize_chat_payload(
    parsed: dict[str, Any],
    *,
    allow_sources: bool,
    has_pdf_text: bool,
    fallback_sources: list[dict[str, Any]] | None = None,
    question: str = "",
) -> dict[str, Any]:
    raw_ans = parsed.get("answer")
    if isinstance(raw_ans, list):
        answer = [str(x).strip() for x in raw_ans if str(x).strip()]
    else:
        txt = str(raw_ans or "").strip()
        answer = [p.strip() for p in txt.split("\n\n") if p.strip()] if txt else []
    if not answer:
        answer = ["Here is the answer based on the available information."]

    raw_bullets = parsed.get("bullets")
    bullets = [str(b).strip() for b in raw_bullets if str(b).strip()] if isinstance(raw_bullets, list) else []

    sources: list[dict[str, Any]] = []
    if allow_sources:
        raw_sources = parsed.get("sources")
        if isinstance(raw_sources, list):
            for s in raw_sources:
                if isinstance(s, dict) and (s.get("doc") or s.get("docTitle")):
                    try:
                        page_val = int(s.get("page") or 1)
                    except (TypeError, ValueError):
                        page_val = 1
                    sources.append(
                        {
                            "doc": str(s.get("doc") or s.get("docTitle") or "Document"),
                            "page": max(1, page_val),
                            "snippet": str(s.get("snippet") or "")[:240],
                        }
                    )
        if not sources and fallback_sources:
            sources = fallback_sources

    heading = str(parsed.get("heading") or "MINDORA AI Answer")
    diagram = normalize_chat_diagram(parsed.get("diagram"))
    if diagram is None and _wants_diagram(question):
        diagram = synthesize_diagram_from_chat(heading, bullets, answer)

    return {
        "heading": heading,
        "answer": answer,
        "bullets": bullets,
        "sources": sources,
        "diagram": diagram,
        "hasPdfText": has_pdf_text,
        "model": llm_engine.model_info(),
    }


@app.post("/chat", dependencies=[Depends(verify_api_key)])
def chat(req: ChatRequest):
    question = req.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="Please provide a question.")

    history_block = _format_history(req.history)

    diagram_hint = (
        "Include a 'diagram' object in the JSON: "
        '{"title": string, "type": "flowchart"|"hierarchy"|"cycle"|"architecture", "nodes": [{"id": string, "label": string, "kind": "start"|"process"|"decision"|"end"}], "edges": [{"from": string, "to": string, "label": string}]}.'
        if _wants_diagram(question)
        else "Optionally include a 'diagram' object (with title, type, nodes, edges) only when a flowchart or architecture diagram helps clarify the answer; otherwise omit it."
    )

    if req.mode == "general" or not req.sources:
        system_prompt = (
            "You are MINDORA AI, a helpful general-purpose AI assistant. "
            "Answer the user's question clearly and accurately using your general knowledge without referencing uploaded PDFs. "
            "Format any mathematical, physics, or chemical equations cleanly in LaTeX ($...$ inline, $$...$$ display). "
            f"{diagram_hint} "
            "Return strict JSON matching: "
            '{"heading": string, "answer": string[], "bullets": string[], "sources": [], "diagram": object|null}. '
            "Always keep sources as an empty array []."
        )
        user_prompt = f"{history_block}Question: {question}"
        try:
            parsed = llm_engine.generate_json(system_prompt=system_prompt, user_prompt=user_prompt)
        except ValueError:
            try:
                prose = llm_engine.generate_text(
                    system_prompt="You are MINDORA AI, a helpful assistant. Answer the user's question clearly and directly.",
                    user_prompt=user_prompt,
                    force_json=False,
                )
                parsed = _prose_to_chat_payload(prose)
            except WeissLlmNotReadyError as exc:
                raise HTTPException(status_code=503, detail=str(exc)) from exc
            except Exception as exc:
                raise HTTPException(status_code=500, detail=f"MINDORA LLM generation failed: {exc}") from exc
        except WeissLlmNotReadyError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"MINDORA LLM generation failed: {exc}") from exc

        return _normalize_chat_payload(parsed, allow_sources=False, has_pdf_text=False, question=question)

    raw_sources = [s.model_dump() for s in req.sources]
    has_pdf_text = any(bool(s.pages and any((p.text or "").strip() for p in s.pages)) for s in req.sources)
    doc_ids = [str(s.id or s.title) for s in req.sources]

    passages: list[dict[str, Any]] = []
    if has_pdf_text:
        try:
            knowledge_engine.index_documents_if_needed(raw_sources)
            retrieval = knowledge_engine.retrieve(question, doc_ids=doc_ids)
            passages = retrieval.get("passages", [])
        except Exception:
            passages = []
        if not passages:
            passages = knowledge_engine.lexical_fallback_retrieve(question, raw_sources)

    inline_context, _ = _build_inline_context(req.sources, max_chars=12000)

    if has_pdf_text and not passages and not inline_context.strip():
        return {
            "heading": "No readable text found in selected documents",
            "answer": [
                "No extractable text was found inside the selected PDFs yet.",
                "If this is a scanned or handwritten PDF, re-upload or run OCR so MINDORA AI can read its pages.",
            ],
            "bullets": [],
            "sources": [],
            "hasPdfText": False,
            "model": llm_engine.model_info(),
        }

    fallback_sources: list[dict[str, Any]] = []
    if passages:
        context_block = "\n\n".join(
            f"[{p['docTitle']} | Page {p['page']}] {p['text']}" for p in passages
        )
        seen_src: set[tuple[str, int]] = set()
        for p in passages[:4]:
            key = (str(p.get("docTitle") or "Document"), int(p.get("page") or 1))
            if key not in seen_src:
                seen_src.add(key)
                fallback_sources.append({"doc": key[0], "page": key[1], "snippet": str(p.get("text") or "")[:180]})
    else:
        context_block = inline_context
        for src in req.sources[:3]:
            if src.pages:
                first_page = next((p for p in src.pages if (p.text or "").strip()), None)
                if first_page:
                    fallback_sources.append(
                        {"doc": src.title, "page": int(first_page.page or 1), "snippet": " ".join(first_page.text.split())[:180]}
                    )

    system_prompt = (
        "You are MINDORA AI, a helpful academic study assistant. "
        "When document excerpts are provided, answer the user's question thoroughly from those excerpts (including summaries, overviews, definitions, and explanations) and cite matching page numbers. "
        "Only say information is not in the documents if the excerpts genuinely do not discuss the topic. "
        "Format equations and scientific formulas cleanly using LaTeX ($...$ inline, $$...$$ display). "
        f"{diagram_hint} "
        "Return strict JSON matching: "
        '{"heading": string, "answer": string[], "bullets": string[], "sources": [{"doc": string, "page": integer, "snippet": string}], "diagram": object|null}. '
        "Never invent fake page numbers."
    )
    user_prompt = f"{history_block}Selected sources:\n{context_block}\n\nQuestion: {question}"
    try:
        parsed = llm_engine.generate_json(system_prompt=system_prompt, user_prompt=user_prompt)
    except ValueError:
        try:
            prose = llm_engine.generate_text(
                system_prompt="You are MINDORA AI, a helpful academic study assistant. Answer the user's question clearly from the selected source excerpts.",
                user_prompt=user_prompt,
                force_json=False,
            )
            parsed = _prose_to_chat_payload(prose)
        except WeissLlmNotReadyError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"MINDORA LLM generation failed: {exc}") from exc
    except WeissLlmNotReadyError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"MINDORA LLM generation failed: {exc}") from exc

    return _normalize_chat_payload(
        parsed,
        allow_sources=True,
        has_pdf_text=has_pdf_text,
        fallback_sources=fallback_sources,
        question=question,
    )


@app.post("/ai/topics", dependencies=[Depends(verify_api_key)])
def ai_topics(req: TopicsRequest):
    context, _ = _build_inline_context([SourcePayload(title=req.docTitle, pages=req.pages)], max_chars=9000)
    system_prompt = 'Return strict JSON: {"tags": string[]} with 3 to 5 concise lowercase study tags without #.'
    user_prompt = f"Extract 3 to 5 concise study topic tags for:\n\n{context}"
    try:
        parsed = llm_engine.generate_json(system_prompt=system_prompt, user_prompt=user_prompt)
        tags = [str(t).strip().lstrip("#").lower() for t in (parsed.get("tags") or []) if str(t).strip()]
        return {"tags": list(dict.fromkeys(tags))[:5], "model": llm_engine.model_info()}
    except WeissLlmNotReadyError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"MINDORA AI topic detection failed: {exc}") from exc


_TOOL_LENGTH_HINTS = {
    "summary": {
        "Short": "Write a quick executive brief (2-3 crisp sections).",
        "Default": "Write a balanced 4-section summary covering core concepts and takeaways.",
        "Long": "Write a comprehensive, detailed multi-section summary.",
    },
    "notes": {
        "Short": "Write a compact quick-reference cheat sheet of essential definitions and formulas.",
        "Default": "Write standard topic-organized study notes.",
        "Long": "Write a full, in-depth study guide with derivations and examples.",
    },
    "audio": {
        "Short": "Keep episode short (~2 min, 5-6 tight spoken sentences).",
        "Default": "Keep episode standard (~4 min, 8-12 spoken sentences).",
        "Long": "Create a rich long episode (~7 min, 14-18 detailed spoken sentences).",
    },
    "video": {
        "Short": "Keep pacing tight with 3-4 focused visual scenes.",
        "Default": "Structure 5-6 well-paced visual scenes.",
        "Long": "Structure 7-8 thorough visual scenes.",
    },
    "slides": {
        "Short": "Build a concise 4-5 slide deck.",
        "Default": "Build a balanced 6-8 slide deck.",
        "Long": "Build an expanded 9-12 slide deck.",
    },
    "mindmap": {
        "Short": "Keep the mind map focused with 4 top-level branches.",
        "Default": "Build a balanced 6-branch mind map.",
        "Long": "Build an expanded 8-branch mind map.",
    },
    "flashcards": {
        "Short": "Generate 6 focused flashcards.",
        "Default": "Generate 12 balanced flashcards.",
        "Long": "Generate 18 thorough flashcards.",
    },
    "quiz": {
        "Short": "Generate 5 focused quiz questions.",
        "Default": "Generate 8 balanced quiz questions.",
        "Long": "Generate 10 thorough quiz questions.",
    },
    "report": {
        "Short": "Write a short executive brief report.",
        "Default": "Write a balanced structured study report.",
        "Long": "Write a comprehensive, in-depth analytical paper.",
    },
    "infographic": {
        "Short": "Keep infographic concise with 2 key stats and 3 pillars.",
        "Default": "Keep infographic standard with 3 key stats and 4 pillars.",
        "Long": "Make infographic detailed with 4 key stats and 5 pillars.",
    },
}


def _build_custom_hints(
    *,
    language: str = "English",
    fmt: str | None = None,
    length: str = "Default",
    difficulty: str = "",
    tool_type: str = "",
    focus: str = "",
) -> str:
    clean_lang = language if language in ("English", "Kannada", "Hindi") else "English"
    clean_len = length if length in ("Short", "Default", "Long") else "Default"
    clean_diff = difficulty if difficulty in ("Easy", "Medium", "Hard") else ""
    lang_hint = (
        "LANGUAGE REQUIREMENT: Write all titles, headings, questions, options, dialogue, and explanations strictly in Kannada (ಕನ್ನಡ script), keeping LaTeX equations intact."
        if clean_lang == "Kannada"
        else "LANGUAGE REQUIREMENT: Write all titles, headings, questions, options, dialogue, and explanations strictly in Hindi (हिन्दी Devanagari script), keeping LaTeX equations intact."
        if clean_lang == "Hindi"
        else "Write in clear English."
    )
    parts = [lang_hint]
    if fmt:
        parts.append(f"Format style: {fmt.strip()[:60]}.")
    tool_len_hint = _TOOL_LENGTH_HINTS.get(tool_type, {}).get(clean_len)
    if tool_len_hint:
        parts.append(tool_len_hint)
    elif clean_len == "Short":
        parts.append("Keep output concise and brief.")
    elif clean_len == "Long":
        parts.append("Make output comprehensive and detailed.")
    if clean_diff:
        diff_desc = (
            "focus on direct recall and foundational concepts"
            if clean_diff == "Easy"
            else "require multi-step reasoning, subtle distinctions, and applied problem-solving"
            if clean_diff == "Hard"
            else "balance foundational checks with conceptual application"
        )
        parts.append(f"Difficulty level: {clean_diff} ({diff_desc}).")
    if focus and focus.strip():
        parts.append(f"User focus: {focus.strip()[:400]}.")
    return " ".join(parts)


def _coerce_answer_index(raw_ans: Any, opt_count: int) -> int | None:
    if isinstance(raw_ans, bool):
        return None
    if isinstance(raw_ans, int):
        return raw_ans if 0 <= raw_ans < opt_count else None
    s = str(raw_ans or "").strip()
    if s.isdigit():
        idx = int(s)
        return idx if 0 <= idx < opt_count else None
    if len(s) == 1 and s.upper() in ("A", "B", "C", "D"):
        idx = ord(s.upper()) - ord("A")
        return idx if 0 <= idx < opt_count else None
    return None


@app.post("/ai/quiz", dependencies=[Depends(verify_api_key)])
def ai_quiz(req: QuizRequest):
    if not req.pages:
        raise HTTPException(status_code=400, detail="No PDF pages were provided for quiz generation.")
    context, _ = _build_inline_context(
        [SourcePayload(title=req.docTitle, subject=req.subject, tags=req.tags, pages=req.pages)],
        max_chars=14000,
    )
    custom_hints = _build_custom_hints(
        language=req.language,
        fmt=req.format,
        length=req.length,
        difficulty=req.difficulty,
        tool_type="quiz",
        focus=req.focus,
    )
    q_count = 5 if req.length == "Short" else (10 if req.length == "Long" else 8)
    system_prompt = (
        "You are an academic quiz author. Format any equations or scientific formulas using inline LaTeX $...$. "
        f"{custom_hints} "
        "Return strict JSON: "
        '{"keyTerms": string[], "questions": [{"question": string, "options": [string,string,string,string], "answer": integer, "explain": string, "page": integer}]}. '
        f"Generate up to {q_count} questions grounded in the pages, with integer answer index 0..3."
    )
    try:
        parsed = llm_engine.generate_json(system_prompt=system_prompt, user_prompt=f"Create revision quiz from:\n\n{context}")
        valid_q = []
        for q in (parsed.get("questions") or []):
            if not isinstance(q, dict) or not q.get("question"):
                continue
            raw_opts = q.get("options")
            if isinstance(raw_opts, dict):
                raw_opts = [raw_opts[k] for k in sorted(raw_opts.keys())]
            if not isinstance(raw_opts, list):
                continue
            opts = [str(o).strip() for o in raw_opts if str(o).strip()][:4]
            if len(opts) < 2:
                continue
            ans_idx = _coerce_answer_index(q.get("answer"), len(opts))
            if ans_idx is None:
                continue
            valid_q.append({
                "question": str(q["question"]).strip(),
                "options": opts,
                "answer": ans_idx,
                "explain": str(q.get("explain") or "").strip(),
                "page": q.get("page") if isinstance(q.get("page"), int) else None,
            })
        if not valid_q:
            raise HTTPException(status_code=422, detail="MINDORA LLM could not produce valid quiz questions.")
        return {
            "questions": valid_q[:q_count],
            "keyTerms": [str(t).strip() for t in (parsed.get("keyTerms") or []) if str(t).strip()][:6],
            "model": llm_engine.model_info(),
        }
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=f"MINDORA LLM returned incomplete quiz formatting: {exc}") from exc
    except WeissLlmNotReadyError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"MINDORA AI quiz generation failed: {exc}") from exc


STUDIO_PROMPTS = {
    "summary": ('Create an executive summary titled "{title}" as JSON: {"sections": [{"heading": string, "items": string[]}]}.'),
    "notes": ('Create organized study notes titled "{title}" as JSON: {"sections": [{"heading": string, "items": string[]}]}.'),
    "report": ('Create a structured study report titled "{title}" as JSON: {"sections": [{"heading": string, "items": string[]}]}.'),
    "table": ('Extract a comparison glossary table titled "{title}" as JSON: {"rows": [{"term": string, "definition": string, "source": string, "page": string}]}.'),
    "mindmap": ('Create a {branches}-branch mind map for "{title}" as JSON: {"center": string, "branches": [{"label": string, "children": string[]}]}.'),
    "slides": ('Create a {slides} slide study deck for "{title}" as JSON: {"slides": [{"title": string, "bullets": string[]}]}.'),
    "audio": ('Write a {sentences} sentence audio overview script for "{title}" as JSON: {"script": string[]}.'),
    "video": ('Create a {scenes} scene narrated video study overview for "{title}" with concise 3-6 word slide titles, 2-3 sentence narration, clear visual diagram description, and 3 punchy bullet points (max 8 words each) as JSON: {"title": string, "durationLabel": string, "scenes": [{"title": string, "narration": string, "visualCue": string, "keyPoints": string[]}]}.'),
    "infographic": ('Create an infographic summary for "{title}" with {stats} highlight stats and {pillars} core pillars as JSON: {"title": string, "subtitle": string, "stats": [{"label": string, "value": string}], "pillars": [{"title": string, "summary": string, "points": string[]}], "takeaway": string}.'),
    "flashcards": ('Create up to {cards} study flashcards for "{title}" as JSON: {"cards": [{"front": string, "back": string}]}.'),
}


def _studio_schema_hint(tool_type: str, title: str, length: str) -> str:
    clean_len = length if length in ("Short", "Default", "Long") else "Default"
    template = STUDIO_PROMPTS[tool_type]
    replacements = {
        "{title}": title,
        "{branches}": "4" if clean_len == "Short" else ("8" if clean_len == "Long" else "6"),
        "{slides}": "4-to-5" if clean_len == "Short" else ("9-to-12" if clean_len == "Long" else "6-to-8"),
        "{sentences}": "5-to-6" if clean_len == "Short" else ("14-to-18" if clean_len == "Long" else "8-to-12"),
        "{scenes}": "3-to-4" if clean_len == "Short" else ("7-to-8" if clean_len == "Long" else "5-to-6"),
        "{stats}": "2" if clean_len == "Short" else ("4" if clean_len == "Long" else "3"),
        "{pillars}": "3" if clean_len == "Short" else ("5" if clean_len == "Long" else "4"),
        "{cards}": "6" if clean_len == "Short" else ("18" if clean_len == "Long" else "12"),
    }
    hint = template
    for key, val in replacements.items():
        hint = hint.replace(key, val)
    return hint


def _tts_lang_hint(language: str) -> str:
    if language == "Kannada":
        return "kn"
    if language == "Hindi":
        return "hi"
    return "en"


@app.post("/ai/tts", dependencies=[Depends(verify_api_key)])
def ai_tts(req: TtsRequest):
    clean_text = " ".join((req.text or "").split()).strip()[:4800]
    if not clean_text:
        raise HTTPException(status_code=400, detail="Please provide text to synthesize.")

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        wav_path = Path(tmp.name)

    lang_hint = _tts_lang_hint(req.language)

    try:
        # 1. Windows built-in SAPI via PowerShell .NET SpeechSynthesizer (zero extra dependencies)
        if sys.platform.startswith("win"):
            ps_bin = shutil.which("powershell") or shutil.which("pwsh")
            if ps_bin:
                ps_script = (
                    "Add-Type -AssemblyName System.Speech; "
                    "$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
                    "try { "
                    "$target = $env:WEISS_TTS_LANG; "
                    "$match = $synth.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq $target } | Select-Object -First 1; "
                    "if ($match) { $synth.SelectVoice($match.VoiceInfo.Name) } "
                    "} catch {} "
                    "$synth.SetOutputToWaveFile($env:WEISS_TTS_OUT); "
                    "$synth.Speak($env:WEISS_TTS_TEXT); "
                    "$synth.SetOutputToNull(); "
                    "$synth.Dispose();"
                )
                env = os.environ.copy()
                env["WEISS_TTS_TEXT"] = clean_text
                env["WEISS_TTS_OUT"] = str(wav_path)
                env["WEISS_TTS_LANG"] = lang_hint
                proc = subprocess.run(
                    [ps_bin, "-NoProfile", "-NonInteractive", "-Command", ps_script],
                    env=env,
                    capture_output=True,
                    timeout=45,
                    check=False,
                )
                if proc.returncode == 0 and wav_path.exists() and wav_path.stat().st_size > 44:
                    return {
                        "audioBase64": base64.b64encode(wav_path.read_bytes()).decode("ascii"),
                        "mimeType": "audio/wav",
                        "provider": "weiss",
                        "voice": "windows-sapi",
                    }

        # 2. pyttsx3 (initialize COM apartment on Windows FastAPI worker threads)
        try:
            import pyttsx3  # type: ignore

            pythoncom_mod = None
            if sys.platform.startswith("win"):
                try:
                    import pythoncom  # type: ignore

                    pythoncom.CoInitialize()
                    pythoncom_mod = pythoncom
                except Exception:
                    pythoncom_mod = None
            try:
                engine = pyttsx3.init()
                engine.save_to_file(clean_text, str(wav_path))
                engine.runAndWait()
                if wav_path.exists() and wav_path.stat().st_size > 44:
                    return {
                        "audioBase64": base64.b64encode(wav_path.read_bytes()).decode("ascii"),
                        "mimeType": "audio/wav",
                        "provider": "weiss",
                        "voice": "pyttsx3-local",
                    }
            finally:
                if pythoncom_mod is not None:
                    try:
                        pythoncom_mod.CoUninitialize()
                    except Exception:
                        pass
        except Exception:
            pass

        # 3. espeak-ng / espeak (Linux/macOS/Windows CLI)
        espeak_bin = shutil.which("espeak-ng") or shutil.which("espeak")
        if espeak_bin:
            cmd = [espeak_bin, "-v", lang_hint, "-w", str(wav_path), clean_text]
            proc = subprocess.run(cmd, capture_output=True, timeout=30, check=False)
            if (proc.returncode != 0 or not wav_path.exists() or wav_path.stat().st_size <= 44) and lang_hint != "en":
                subprocess.run([espeak_bin, "-w", str(wav_path), clean_text], capture_output=True, timeout=30, check=False)
            if wav_path.exists() and wav_path.stat().st_size > 44:
                return {
                    "audioBase64": base64.b64encode(wav_path.read_bytes()).decode("ascii"),
                    "mimeType": "audio/wav",
                    "provider": "weiss",
                    "voice": Path(espeak_bin).name,
                }

        # 4. macOS built-in `say` + `afconvert`
        if sys.platform == "darwin":
            say_bin = shutil.which("say")
            afconvert_bin = shutil.which("afconvert")
            if say_bin and afconvert_bin:
                aiff_path = wav_path.with_suffix(".aiff")
                try:
                    subprocess.run([say_bin, "-o", str(aiff_path), clean_text], capture_output=True, timeout=30, check=True)
                    subprocess.run(
                        [afconvert_bin, "-f", "WAVE", "-d", "LEI16", str(aiff_path), str(wav_path)],
                        capture_output=True,
                        timeout=30,
                        check=True,
                    )
                    if wav_path.exists() and wav_path.stat().st_size > 44:
                        return {
                            "audioBase64": base64.b64encode(wav_path.read_bytes()).decode("ascii"),
                            "mimeType": "audio/wav",
                            "provider": "weiss",
                            "voice": "macos-say",
                        }
                except Exception:
                    pass
                finally:
                    aiff_path.unlink(missing_ok=True)

        # 5. Piper neural offline TTS if configured
        piper_bin = shutil.which("piper")
        piper_model = os.getenv("WEISS_PIPER_MODEL", "").strip()
        if piper_bin and piper_model:
            proc = subprocess.run(
                [piper_bin, "--model", piper_model, "--output_file", str(wav_path)],
                input=clean_text,
                text=True,
                capture_output=True,
                timeout=45,
                check=False,
            )
            if proc.returncode == 0 and wav_path.exists() and wav_path.stat().st_size > 44:
                return {
                    "audioBase64": base64.b64encode(wav_path.read_bytes()).decode("ascii"),
                    "mimeType": "audio/wav",
                    "provider": "weiss",
                    "voice": "piper-local",
                }

        raise HTTPException(
            status_code=503,
            detail="Local MINDORA AI speech synthesis requires pyttsx3 or espeak-ng installed in your Python environment.",
        )
    finally:
        if wav_path.exists():
            wav_path.unlink(missing_ok=True)


@app.post("/ai/studio", dependencies=[Depends(verify_api_key)])
def ai_studio(req: StudioRequest):
    if not req.entries:
        raise HTTPException(status_code=400, detail="Select at least one source first.")
    if req.type not in STUDIO_PROMPTS:
        raise HTTPException(status_code=400, detail=f"Unsupported studio tool: {req.type}")

    context, has_pdf_text = _build_inline_context(req.entries, max_chars=15000)
    schema_hint = _studio_schema_hint(req.type, req.title, req.length)
    custom_hints = _build_custom_hints(
        language=req.language,
        fmt=req.format,
        length=req.length,
        difficulty=req.difficulty,
        tool_type=req.type,
        focus=req.focus,
    )
    math_hint = (
        "Write equations as natural spoken words suitable for text-to-speech."
        if req.type == "audio"
        else "Format mathematical, physics, and chemical equations cleanly using LaTeX ($...$ inline, $$...$$ display)."
    )
    system_prompt = f"You are MINDORA AI. Output valid JSON only matching the requested schema. {math_hint} {custom_hints} {schema_hint}"
    user_prompt = f"{custom_hints}\n\nSources:\n\n{context}"
    try:
        try:
            parsed = llm_engine.generate_json(system_prompt=system_prompt, user_prompt=user_prompt)
        except ValueError as json_err:
            if req.type in ("summary", "notes", "report", "audio"):
                prose = llm_engine.generate_text(
                    system_prompt=f"You are MINDORA AI. {math_hint} {custom_hints}",
                    user_prompt=user_prompt,
                    force_json=False,
                )
                lines = [ln.strip("-• ").strip() for ln in prose.splitlines() if ln.strip()]
                if not lines:
                    raise HTTPException(status_code=422, detail=f"MINDORA LLM could not generate {req.type}: {json_err}") from json_err
                parsed = {"script": lines} if req.type == "audio" else {"sections": [{"heading": req.title, "items": lines}]}
            else:
                raise HTTPException(status_code=422, detail=f"MINDORA LLM returned incomplete JSON for {req.type}: {json_err}") from json_err

        normalized = _normalize_studio_payload(req.type, req.title, parsed)
        return {**normalized, "hasPdfText": has_pdf_text, "model": llm_engine.model_info()}
    except HTTPException:
        raise
    except WeissLlmNotReadyError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"MINDORA AI studio generation failed: {exc}") from exc


# ---------------------------------------------------------------------------
# AI Exam Studio endpoints (local Ollama + Qwen integration — no duplicate model)
# ---------------------------------------------------------------------------
class ExamAnalyzeRequest(BaseModel):
    docTitle: str = "Document"
    subject: str | None = None
    pages: list[PagePayload] = Field(default_factory=list)


class ExamGenerateRequest(BaseModel):
    title: str = "Exam"
    docTitle: str = "Document"
    format: str = "mcq"  # "mcq" | "written"
    numQuestions: int = 10
    difficulty: str = "Mixed"
    selectedTopics: list[str] = Field(default_factory=list)
    marksPerQuestion: float = 2.0
    pages: list[PagePayload] = Field(default_factory=list)


class ExamEvaluateItem(BaseModel):
    id: str
    number: int = 1
    question: str
    topic: str = "General"
    maxMarks: float = 10.0
    expectedLength: str = "medium"
    markingCriteria: list[str] = Field(default_factory=list)
    modelAnswer: str = ""
    studentAnswer: str = ""


class ExamEvaluateRequest(BaseModel):
    title: str = "Exam"
    docTitle: str = "Document"
    items: list[ExamEvaluateItem] = Field(default_factory=list)


@app.post("/exam/analyze", dependencies=[Depends(verify_api_key)])
def exam_analyze(req: ExamAnalyzeRequest):
    if not req.pages:
        raise HTTPException(status_code=400, detail="PDF page text is required to analyze.")
    context, has_pdf_text = _build_inline_context(
        [SourcePayload(title=req.docTitle, subject=req.subject, pages=req.pages)],
        max_chars=16000,
    )
    if not has_pdf_text:
        raise HTTPException(status_code=400, detail="No readable text found in the uploaded PDF.")

    system_prompt = (
        "You are an academic examiner analyzing a PDF document. Output valid JSON only matching this exact schema: "
        '{"overview": string, "topics": [{"name": string, "summary": string, "pageRefs": int[]}], '
        '"chapters": [{"title": string, "summary": string, "pageRefs": int[]}], '
        '"definitions": [{"term": string, "definition": string, "page": int|null}], '
        '"concepts": string[], "formulas": string[], '
        '"explanations": [{"title": string, "summary": string, "page": int|null}], '
        '"examFacts": string[]}. '
        "Ground every item strictly in the provided text. Do not invent facts. Use LaTeX ($...$) for equations."
    )
    user_prompt = f"Analyze this document for creating an exam:\n\n{context}"
    try:
        parsed = llm_engine.generate_json(system_prompt=system_prompt, user_prompt=user_prompt)
        if not isinstance(parsed, dict):
            parsed = {}
        return {**parsed, "hasPdfText": True, "model": llm_engine.model_info()}
    except WeissLlmNotReadyError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"MINDORA AI exam analysis failed: {exc}") from exc


@app.post("/exam/generate", dependencies=[Depends(verify_api_key)])
def exam_generate(req: ExamGenerateRequest):
    if not req.pages:
        raise HTTPException(status_code=400, detail="PDF page text is required to generate an exam.")
    fmt = req.format.strip().lower()
    if fmt not in ("mcq", "written"):
        raise HTTPException(status_code=400, detail='Exam format must be "mcq" or "written".')
    count = max(1, min(30, int(req.numQuestions or 5)))
    context, has_pdf_text = _build_inline_context(
        [SourcePayload(title=req.docTitle, pages=req.pages)],
        max_chars=18000,
    )
    if not has_pdf_text:
        raise HTTPException(status_code=400, detail="No readable text found in the uploaded PDF.")

    topics_line = (
        f"Focus on these topics from the PDF: {', '.join(req.selectedTopics[:15])}."
        if req.selectedTopics
        else "Cover important topics evenly across the document."
    )
    if fmt == "mcq":
        system_prompt = (
            f"You are an academic examiner. Output valid JSON only matching: "
            f'{{"questions": [{{"question": string, "options": [string, string, string, string], '
            f'"answer": 0|1|2|3, "explanation": string, "topic": string, "chapter": string, "page": int|null}}]}}. '
            f"Generate exactly {count} unique multiple-choice questions strictly grounded in the PDF. "
            f"Difficulty: {req.difficulty}. {topics_line} Do not repeat questions or invent facts. Use LaTeX ($...$) for formulas."
        )
    else:
        system_prompt = (
            f"You are an academic examiner. Output valid JSON only matching: "
            f'{{"questions": [{{"question": string, "expectedLength": "short"|"medium"|"long", '
            f'"topic": string, "chapter": string, "page": int|null, '
            f'"markingCriteria": string[], "modelAnswer": string}}]}}. '
            f"Generate exactly {count} unique descriptive written questions worth {req.marksPerQuestion} marks each, "
            f"strictly grounded in the PDF. Difficulty: {req.difficulty}. {topics_line} "
            f"Include clear markingCriteria points and an accurate modelAnswer. Use LaTeX ($...$) for formulas."
        )

    user_prompt = f"Document: {req.docTitle}\n\n{context}"
    try:
        parsed = llm_engine.generate_json(system_prompt=system_prompt, user_prompt=user_prompt)
        questions = parsed.get("questions", []) if isinstance(parsed, dict) else []
        return {"questions": questions, "model": llm_engine.model_info()}
    except WeissLlmNotReadyError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"MINDORA AI exam generation failed: {exc}") from exc


@app.post("/exam/evaluate", dependencies=[Depends(verify_api_key)])
def exam_evaluate(req: ExamEvaluateRequest):
    if not req.items:
        raise HTTPException(status_code=400, detail="No questions provided for evaluation.")

    blocks = []
    for item in req.items:
        criteria_text = "\n".join(f"- {c}" for c in item.markingCriteria)
        blocks.append(
            f"--- QUESTION {item.number} (id: {item.id}, maxMarks: {item.maxMarks}, topic: {item.topic}) ---\n"
            f"Question: {item.question}\n"
            f"Marking Criteria:\n{criteria_text}\n"
            f"Model Answer: {item.modelAnswer}\n"
            f"Student Answer: {item.studentAnswer.strip() or '[NO ANSWER SUBMITTED]'}"
        )

    system_prompt = (
        "You are a fair, rigorous academic examiner evaluating descriptive written exam answers. "
        "Grade by conceptual correctness, completeness, accuracy, and relevance — NOT simple keyword matching. "
        "Accept valid paraphrasing. Award 0 if blank or irrelevant, and never exceed maxMarks. "
        'Output valid JSON only: {"results": [{"id": string, "marksAwarded": number, "feedback": string, '
        '"missingConcepts": string[], "mistakes": string[]}], "summary": string}.'
    )
    user_prompt = "\n\n".join(blocks)
    try:
        parsed = llm_engine.generate_json(system_prompt=system_prompt, user_prompt=user_prompt)
        if not isinstance(parsed, dict):
            parsed = {}
        return {
            "results": parsed.get("results", []),
            "summary": parsed.get("summary", ""),
            "model": llm_engine.model_info(),
        }
    except WeissLlmNotReadyError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"MINDORA AI exam evaluation failed: {exc}") from exc

