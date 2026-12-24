"""WEISS Knowledge Engine - Local document embeddings, FAISS vector store, and grounded passage retrieval."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

from ..config import WeissConfig
from ..pdf_engine.processor import chunk_text


class KnowledgeEngineError(RuntimeError):
    """Raised when embedding or vector storage dependencies are unavailable."""


class WeissKnowledgeEngine:
    def __init__(self, cfg: WeissConfig):
        self.cfg = cfg
        self.store_dir: Path = cfg.vector_store_dir
        self.meta_path: Path = self.store_dir / "chunks.json"
        self.faiss_path: Path = self.store_dir / "index.faiss"
        self._embedder = None
        self._chunks: list[dict[str, Any]] = []
        self._vectors: list[list[float]] = []
        self._faiss_index = None
        self._load_store()

    def status(self) -> dict[str, Any]:
        has_st = False
        has_faiss = False
        try:
            import sentence_transformers  # noqa: F401

            has_st = True
        except ImportError:
            pass
        try:
            import faiss  # noqa: F401

            has_faiss = True
        except ImportError:
            pass

        doc_ids = sorted({c["docId"] for c in self._chunks})
        return {
            "available": has_st,
            "embeddingModel": self.cfg.embedding_model_id,
            "embeddingDevice": self.cfg.embedding_device,
            "vectorBackend": "FAISS (IndexFlatIP)" if has_faiss else "NumPy Cosine Store",
            "indexedDocuments": len(doc_ids),
            "indexedChunks": len(self._chunks),
            "status": "ready" if has_st else "missing_sentence_transformers",
        }

    def _get_embedder(self):
        if self._embedder is not None:
            return self._embedder
        try:
            from sentence_transformers import SentenceTransformer
        except ImportError as exc:
            raise KnowledgeEngineError(
                "sentence-transformers is required for embeddings. Install from weiss_ai/requirements.txt."
            ) from exc
        self._embedder = SentenceTransformer(self.cfg.embedding_model_id, device=self.cfg.embedding_device)
        return self._embedder

    def _embed_texts(self, texts: list[str]) -> list[list[float]]:
        embedder = self._get_embedder()
        vecs = embedder.encode(texts, normalize_embeddings=True, show_progress_bar=False)
        return [[float(x) for x in row] for row in vecs]

    def _load_store(self) -> None:
        if not self.meta_path.exists():
            return
        try:
            payload = json.loads(self.meta_path.read_text(encoding="utf-8"))
            self._chunks = payload.get("chunks", [])
            self._vectors = payload.get("vectors", [])
        except Exception:
            self._chunks = []
            self._vectors = []
        self._rebuild_faiss()

    def _save_store(self) -> None:
        self.store_dir.mkdir(parents=True, exist_ok=True)
        payload = {"chunks": self._chunks, "vectors": self._vectors}
        self.meta_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        self._rebuild_faiss()

    def _rebuild_faiss(self) -> None:
        self._faiss_index = None
        if not self._vectors:
            return
        try:
            import faiss
            import numpy as np

            mat = np.array(self._vectors, dtype="float32")
            index = faiss.IndexFlatIP(mat.shape[1])
            index.add(mat)
            self._faiss_index = index
            self.store_dir.mkdir(parents=True, exist_ok=True)
            faiss.write_index(index, str(self.faiss_path))
        except ImportError:
            self._faiss_index = None

    def index_document(
        self,
        *,
        doc_id: str,
        doc_title: str,
        pages: list[dict[str, Any]],
        subject: str | None = None,
        tags: list[str] | None = None,
    ) -> dict[str, Any]:
        # Remove previous chunks for this doc_id so re-indexing is idempotent
        kept_chunks = []
        kept_vectors = []
        for chunk, vec in zip(self._chunks, self._vectors):
            if chunk.get("docId") != doc_id:
                kept_chunks.append(chunk)
                kept_vectors.append(vec)

        new_chunks: list[dict[str, Any]] = []
        for p in pages:
            page_num = int(p.get("page", 1))
            text = str(p.get("text", "")).strip()
            if not text:
                continue
            headings = p.get("headings") or []
            heading = str(headings[0]) if headings else ""
            for idx, piece in enumerate(
                chunk_text(text, chunk_size=self.cfg.chunk_size, overlap=self.cfg.chunk_overlap)
            ):
                new_chunks.append(
                    {
                        "chunkId": f"{doc_id}:p{page_num}:c{idx}",
                        "docId": doc_id,
                        "docTitle": doc_title,
                        "subject": subject,
                        "tags": tags or [],
                        "page": page_num,
                        "heading": heading,
                        "text": piece,
                    }
                )

        if not new_chunks:
            self._chunks = kept_chunks
            self._vectors = kept_vectors
            self._save_store()
            return {"docId": doc_id, "chunksAdded": 0, "totalChunks": len(self._chunks)}

        new_vectors = self._embed_texts([c["text"] for c in new_chunks])
        self._chunks = kept_chunks + new_chunks
        self._vectors = kept_vectors + new_vectors
        self._save_store()
        return {"docId": doc_id, "chunksAdded": len(new_chunks), "totalChunks": len(self._chunks)}

    def index_documents_if_needed(self, sources: list[dict[str, Any]]) -> None:
        """Ensure any incoming source with page text is indexed before retrieval."""
        existing_counts: dict[str, int] = {}
        for c in self._chunks:
            did = str(c.get("docId", ""))
            existing_counts[did] = existing_counts.get(did, 0) + 1

        for src in sources:
            pages = src.get("pages")
            if not isinstance(pages, list) or not pages:
                continue
            doc_id = str(src.get("id") or src.get("title") or "")
            if not doc_id:
                continue
            if existing_counts.get(doc_id, 0) == 0:
                self.index_document(
                    doc_id=doc_id,
                    doc_title=str(src.get("title") or "Untitled.pdf"),
                    pages=pages,
                    subject=src.get("subject"),
                    tags=src.get("tags") or [],
                )

    def retrieve(
        self,
        query: str,
        *,
        doc_ids: list[str] | None = None,
        top_k: int | None = None,
        min_score: float | None = None,
    ) -> dict[str, Any]:
        if not query.strip() or not self._chunks:
            return {"grounded": False, "insufficientEvidence": True, "passages": []}

        k = top_k or self.cfg.retrieval_top_k
        threshold = self.cfg.retrieval_min_score if min_score is None else min_score
        allowed = set(doc_ids) if doc_ids else None

        query_vec = self._embed_texts([query])[0]
        scored: list[tuple[float, dict[str, Any]]] = []

        if self._faiss_index is not None and allowed is None:
            import numpy as np

            q_mat = np.array([query_vec], dtype="float32")
            scores, indices = self._faiss_index.search(q_mat, min(k * 2, len(self._chunks)))
            for sc, idx in zip(scores[0], indices[0]):
                if idx < 0 or idx >= len(self._chunks):
                    continue
                scored.append((float(sc), self._chunks[int(idx)]))
        else:
            for chunk, vec in zip(self._chunks, self._vectors):
                if allowed is not None and chunk.get("docId") not in allowed:
                    continue
                score = sum(a * b for a, b in zip(query_vec, vec))
                scored.append((float(score), chunk))
            scored.sort(key=lambda pair: pair[0], reverse=True)

        passages = []
        for score, chunk in scored[:k]:
            if score < threshold:
                continue
            passages.append(
                {
                    "chunkId": chunk["chunkId"],
                    "docId": chunk["docId"],
                    "docTitle": chunk["docTitle"],
                    "page": chunk["page"],
                    "heading": chunk.get("heading", ""),
                    "score": round(score, 4),
                    "text": chunk["text"],
                }
            )

        return {
            "grounded": len(passages) > 0,
            "insufficientEvidence": len(passages) == 0,
            "passages": passages,
        }

    @staticmethod
    def lexical_fallback_retrieve(
        query: str,
        sources: list[dict[str, Any]],
        *,
        top_k: int = 6,
    ) -> list[dict[str, Any]]:
        """Lightweight BM25-like fallback when sentence-transformers isn't installed or pages are passed inline."""
        q_terms = {w.lower().strip(".,?!:;()[]") for w in query.split() if len(w) > 2}
        scored: list[tuple[float, dict[str, Any]]] = []
        for src in sources:
            pages = src.get("pages") or []
            for p in pages:
                text = str(p.get("text") or "").strip()
                if not text:
                    continue
                tokens = text.lower().split()
                if not tokens:
                    continue
                hits = sum(1 for t in q_terms if t in text.lower())
                if hits == 0:
                    continue
                score = hits / max(1.0, math.sqrt(len(tokens)))
                scored.append(
                    (
                        score,
                        {
                            "docId": src.get("id") or src.get("title"),
                            "docTitle": src.get("title", "Document"),
                            "page": int(p.get("page", 1)),
                            "score": round(score, 4),
                            "text": text[:900],
                        },
                    )
                )
        scored.sort(key=lambda pair: pair[0], reverse=True)
        return [item for _, item in scored[:top_k]]
