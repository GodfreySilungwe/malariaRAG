"""RAG utilities for PraxaApp (renamed for malaria corpus).

Provides retrieval, prompting with guardrails, citation extraction,
and a simple answer API used by the Flask backend.
"""
from typing import List, Tuple
import re
import time
import logging

from langchain_core.documents import Document
from langchain_core.messages import HumanMessage, SystemMessage

import context as context_module
import model as model_module


# Configuration
TOP_K = 4
REFUSE_TEMPLATE = (
    "I don't have adequate context in the provided malaria policies to answer this question accurately. "
    "Please clarify what information you need, such as the treatment, population, or situation."
)
logger = logging.getLogger(__name__)


def _extract_page_number(doc: Document):
    """Extract a page number from document metadata when present."""
    for key in ("page", "page_number", "page_num"):
        value = doc.metadata.get(key)
        if value is None:
            continue
        try:
            return int(value)
        except (TypeError, ValueError):
            return value
    return None


def get_source_label(doc: Document, index: int) -> str:
    """Build a display label for a source, including page numbers when available."""
    title = doc.metadata.get("source") or doc.metadata.get("title") or f"doc_{index}"
    page_number = _extract_page_number(doc)
    if page_number is None:
        return title
    return f"{title} (page {page_number})"


def retrieve_docs_with_scores(query: str, k: int = TOP_K) -> List[Tuple[Document, float]]:
    """Retrieve top-k documents with similarity scores from the vector store.

    Falls back to returning documents without scores if the store does not
    provide scores.
    """
    vs = context_module.get_vector_store()
    try:
        results = vs.similarity_search_with_score(query, k=k)
        return results
    except Exception:
        # fallback: similarity_search returns just documents
        docs = vs.similarity_search(query, k=k)
        return [(d, None) for d in docs]


def build_context_text(docs: List[Document]) -> str:
    """Create a combined context string with inline numbered sources."""
    parts = []
    for i, doc in enumerate(docs, start=1):
        title = get_source_label(doc, i)
        snippet = doc.page_content[:800].strip()
        parts.append(f"[{i}] {title}\n{snippet}")
    return "\n\n".join(parts)


def format_sources(docs: List[Document]) -> List[dict]:
    """Return structured source entries for JSON responses."""
    out = []
    for i, doc in enumerate(docs, start=1):
        page_number = _extract_page_number(doc)
        title = doc.metadata.get("source") or doc.metadata.get("title") or f"Document {i}"
        citation = title if page_number is None else f"{title} (page {page_number})"
        out.append({
            "id": i,
            "source": get_source_label(doc, i),
            "document": title,
            "page": page_number,
            "page_number": page_number,
            "citation": citation,
            "meta": doc.metadata,
        })
    return out


def clean_answer_text(text: str) -> str:
    """Normalize the answer text while preserving inline citation markers."""
    if not text:
        return text

    cleaned = re.sub(r"(?im)^\s*(citations?|references?)\s*:.*$", "", text)
    cleaned = re.sub(r"\n\s*\n\s*(citations?|references?)\s*:.*", "", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned.strip()


def _build_messages(question: str, docs: List[Document]):
    context_text = build_context_text(docs)
    system = SystemMessage(content=(
        "You are a malaria policy reference assistant. Answer ONLY with information explicitly supported by the provided context. "
        "Do not use outside knowledge, guess, or fill gaps with assumptions. "
        "If the context does not adequately answer the question, clearly say: 'I don't have adequate context in the provided malaria policies to answer this accurately.' "
        "Then ask the user to clarify or narrow the question, for example by specifying the treatment, population, or situation. "
        "For multi-part questions, answer supported parts and clearly identify which parts lack adequate context; ask for clarification about those parts. "
        "Write concise answers and include inline citations in the form [n] for supported claims. "
        "Do not add a separate citations list; source metadata is displayed separately."))

    human = HumanMessage(content=(
        f"Context:\n{context_text}\n\nQuestion: {question}\n\n"
        "Provide a short answer paragraph with inline citations like [1] where the answer is supported by the context. "
        "Do not add a separate citations list in the answer text."))
    return [system, human]


def stream_answer_and_sources(question: str, top_k: int = TOP_K, max_tokens: int = 512):
    """Yield response status, generated text chunks, and final source metadata."""
    start = time.time()
    yield {"type": "status", "message": "Searching reference documents"}

    try:
        results = retrieve_docs_with_scores(question, k=top_k)
        docs = [result[0] for result in results]
        sources = format_sources(docs)
        snippets = [doc.page_content[:500] for doc in docs]

        if not docs:
            answer = REFUSE_TEMPLATE
            yield {"type": "token", "text": answer}
            yield {
                "type": "done",
                "answer": answer,
                "sources": [],
                "snippets": [],
                "latency_ms": int((time.time() - start) * 1000),
            }
            return

        yield {"type": "status", "message": "Preparing a policy-based response"}
        chat_model = model_module.get_model()
        answer_parts = []

        for chunk in chat_model.stream(_build_messages(question, docs)):
            content = chunk.content
            if isinstance(content, str):
                text = content
            elif isinstance(content, list):
                text = "".join(
                    item.get("text", "") for item in content
                    if isinstance(item, dict) and item.get("type") == "text"
                )
            else:
                text = ""

            if text:
                answer_parts.append(text)
                yield {"type": "token", "text": text}

        answer = clean_answer_text("".join(answer_parts))
        if not answer:
            yield {
                "type": "error",
                "message": "The model returned no answer text. Please try again.",
                "sources": sources,
                "snippets": snippets,
            }
            return

        yield {
            "type": "done",
            "answer": answer,
            "sources": sources,
            "snippets": snippets,
            "latency_ms": int((time.time() - start) * 1000),
        }
    except Exception:
        logger.exception("Streaming chat request failed")
        yield {
            "type": "error",
            "message": "The policy response could not be completed. Please try again.",
        }


def answer_and_sources(question: str, top_k: int = TOP_K, max_tokens: int = 512) -> dict:
    """Answer a question using retrieval augmented generation.

    Returns JSON-friendly dict with `answer`, `sources`, `snippets`, and `latency_ms`.
    """
    start = time.time()
    results = retrieve_docs_with_scores(question, k=top_k)
    docs = [r[0] for r in results]

    if not docs:
        return {"answer": REFUSE_TEMPLATE, "sources": [], "snippets": [], "latency_ms": int((time.time()-start)*1000)}

    chat_model = model_module.get_model()
    try:
        response = chat_model.invoke(_build_messages(question, docs))
        text = clean_answer_text(response.content)
    except Exception as e:
        text = f"Error invoking model: {e}"

    latency = int((time.time() - start) * 1000)

    return {
        "answer": text,
        "snippets": [d.page_content[:500] for d in docs],
        "sources": format_sources(docs),
        "latency_ms": latency,
    }


if __name__ == "__main__":
    # basic local demo
    q = "What is the recommended treatment for uncomplicated malaria in adults?"
    out = answer_and_sources(q)
    print(out)
