#!/usr/bin/env python3
"""Zero-API structure-aware chunker and local Okapi BM25 retriever (Python 3.12 stdlib)."""

from __future__ import annotations

import argparse
import html
from html.parser import HTMLParser
import json
import math
import pathlib
import re
import sys
from dataclasses import asdict, dataclass

HEADING_RE = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
FENCE_RE = re.compile(r"^\s*(`{3,}|~{3,})(.*)$")
CODE_BOUNDARY_RE = re.compile(
    r"^(?:async\s+def|def|class|export\s+(?:default\s+)?(?:async\s+)?function|export\s+(?:interface|type|class|const)|function|interface|type|func|fn|struct|impl)\s+([A-Za-z_][A-Za-z0-9_]*)"
)
TOKEN_SPLIT_RE = re.compile(r"[A-Za-z0-9_]+")
CAMEL_SPLIT_RE = re.compile(r"(?<=[a-z0-9])(?=[A-Z])")


@dataclass
class Chunk:
    chunk_id: int
    breadcrumb: str
    text: str
    tokens: int
    has_code_fence: bool


def estimate_tokens(text: str) -> int:
    """Deterministic BPE-aligned token estimate without external dependencies."""
    if not text:
        return 0
    return max(1, math.ceil(len(text) / 4))


def tokenize_for_bm25(text: str) -> list[str]:
    """Tokenize text into lowercase lexical and split-identifier terms."""
    tokens: list[str] = []
    for raw in TOKEN_SPLIT_RE.findall(text):
        lower = raw.lower()
        tokens.append(lower)
        if "_" in raw:
            for part in raw.split("_"):
                if part and part.lower() != lower:
                    tokens.append(part.lower())
        camel_parts = CAMEL_SPLIT_RE.sub(" ", raw).split()
        if len(camel_parts) > 1:
            for part in camel_parts:
                p_low = part.lower()
                if p_low and p_low != lower:
                    tokens.append(p_low)
    return tokens


class _HTMLStructureParser(HTMLParser):
    """Extract heading-aware blocks from HTML while ignoring script/style noise."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._in_heading: int | None = None
        self._in_pre = False
        self._buf: list[str] = []
        self.events: list[tuple[str, int, str]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        if t in ("script", "style", "noscript"):
            self._skip_depth += 1
            return
        if self._skip_depth > 0:
            return
        if t in ("h1", "h2", "h3", "h4", "h5", "h6"):
            self._flush_text()
            self._in_heading = int(t[1])
        elif t in ("pre", "code") and t == "pre":
            self._flush_text()
            self._in_pre = True
        elif t in ("p", "div", "section", "article", "li", "tr", "blockquote"):
            self._flush_text()

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in ("script", "style", "noscript") and self._skip_depth > 0:
            self._skip_depth -= 1
            return
        if self._skip_depth > 0:
            return
        if self._in_heading is not None and t == f"h{self._in_heading}":
            title = " ".join("".join(self._buf).split())
            if title:
                self.events.append(("heading", self._in_heading, title))
            self._buf.clear()
            self._in_heading = None
        elif t == "pre" and self._in_pre:
            code = "".join(self._buf).strip("\n")
            if code:
                self.events.append(("code", 0, f"```\n{code}\n```"))
            self._buf.clear()
            self._in_pre = False
        elif t in ("p", "div", "section", "article", "li", "tr", "blockquote"):
            self._flush_text()

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0:
            self._buf.append(data)

    def _flush_text(self) -> None:
        raw = "".join(self._buf)
        self._buf.clear()
        cleaned = " ".join(html.unescape(raw).split())
        if cleaned:
            self.events.append(("block", 0, cleaned))

    def close(self) -> None:
        super().close()
        self._flush_text()


def _parse_markdown_blocks(text: str) -> list[tuple[str, int, str]]:
    """Parse Markdown into (kind, level, content) atomic blocks without breaking fences."""
    lines = text.splitlines()
    events: list[tuple[str, int, str]] = []
    para_buf: list[str] = []
    fence_buf: list[str] = []
    fence_char = ""
    fence_len = 0

    def flush_para() -> None:
        if para_buf:
            block = "\n".join(para_buf).strip()
            if block:
                events.append(("block", 0, block))
            para_buf.clear()

    for line in lines:
        if fence_char:
            fence_buf.append(line)
            m_close = FENCE_RE.match(line)
            if m_close and m_close.group(1)[0] == fence_char and len(m_close.group(1)) >= fence_len and not m_close.group(2).strip():
                events.append(("code", 0, "\n".join(fence_buf)))
                fence_buf.clear()
                fence_char = ""
                fence_len = 0
            continue

        m_open = FENCE_RE.match(line)
        if m_open:
            flush_para()
            fence_char = m_open.group(1)[0]
            fence_len = len(m_open.group(1))
            fence_buf.append(line)
            continue

        m_head = HEADING_RE.match(line)
        if m_head:
            flush_para()
            level = len(m_head.group(1))
            title = m_head.group(2).strip()
            events.append(("heading", level, title))
            continue

        if not line.strip():
            flush_para()
        else:
            para_buf.append(line)

    if fence_buf:
        events.append(("code", 0, "\n".join(fence_buf)))
    flush_para()
    return events


def _parse_code_blocks(text: str) -> list[tuple[str, int, str]]:
    """Parse source code into top-level symbol-bounded atomic blocks."""
    lines = text.splitlines()
    events: list[tuple[str, int, str]] = []
    buf: list[str] = []
    current_symbol = "module"

    def flush_buf() -> None:
        if buf:
            body = "\n".join(buf).strip("\n")
            if body.strip():
                events.append(("block", 0, body))
            buf.clear()

    for line in lines:
        m = CODE_BOUNDARY_RE.match(line)
        if m and buf:
            flush_buf()
            current_symbol = m.group(1)
            events.append(("heading", 2, current_symbol))
        elif m and not buf:
            current_symbol = m.group(1)
            events.append(("heading", 2, current_symbol))
        buf.append(line)

    flush_buf()
    return events


def detect_format(path: pathlib.Path, fmt: str) -> str:
    if fmt != "auto":
        return fmt
    ext = path.suffix.lower()
    if ext in (".md", ".markdown", ".mdx"):
        return "markdown"
    if ext in (".html", ".htm", ".xhtml"):
        return "html"
    if ext in (".py", ".ts", ".tsx", ".js", ".jsx", ".go", ".rs", ".java", ".c", ".cpp", ".ps1", ".sh"):
        return "code"
    return "markdown"


def chunk_document(text: str, doc_format: str = "markdown", max_chunk_tokens: int = 450, default_title: str = "Document") -> list[Chunk]:
    """Chunk text preserving parent heading breadcrumbs and intact code fences."""
    if doc_format == "html":
        parser = _HTMLStructureParser()
        parser.feed(text)
        parser.close()
        events = parser.events
    elif doc_format == "code":
        events = _parse_code_blocks(text)
    else:
        events = _parse_markdown_blocks(text)

    heading_stack: list[tuple[int, str]] = []
    chunks: list[Chunk] = []
    cur_blocks: list[str] = []
    cur_tokens = 0
    cur_breadcrumb = default_title
    cur_has_fence = False

    def current_crumb() -> str:
        if not heading_stack:
            return default_title
        return " > ".join(title for _, title in heading_stack)

    def flush_chunk() -> None:
        nonlocal cur_blocks, cur_tokens, cur_has_fence
        if not cur_blocks:
            return
        body = "\n\n".join(cur_blocks).strip()
        if body:
            chunks.append(
                Chunk(
                    chunk_id=len(chunks) + 1,
                    breadcrumb=cur_breadcrumb,
                    text=body,
                    tokens=estimate_tokens(f"{cur_breadcrumb}\n{body}"),
                    has_code_fence=cur_has_fence,
                )
            )
        cur_blocks = []
        cur_tokens = 0
        cur_has_fence = False

    for kind, level, content in events:
        if kind == "heading":
            flush_chunk()
            while heading_stack and heading_stack[-1][0] >= level:
                heading_stack.pop()
            heading_stack.append((level, content))
            cur_breadcrumb = current_crumb()
            continue

        block_tokens = estimate_tokens(content)
        is_fence = kind == "code" or "```" in content or "~~~" in content

        if cur_blocks and (cur_tokens + block_tokens > max_chunk_tokens):
            flush_chunk()
            cur_breadcrumb = current_crumb()

        if not cur_blocks:
            cur_breadcrumb = current_crumb()

        cur_blocks.append(content)
        cur_tokens += block_tokens
        if is_fence:
            cur_has_fence = True

    flush_chunk()
    return chunks


def rank_bm25(chunks: list[Chunk], query: str, k1: float = 1.5, b: float = 0.75) -> list[tuple[Chunk, float]]:
    """Score and rank chunks locally using Okapi BM25."""
    query_terms = tokenize_for_bm25(query)
    if not chunks or not query_terms:
        return [(c, 0.0) for c in chunks]

    doc_tokens = [tokenize_for_bm25(f"{c.breadcrumb} {c.text}") for c in chunks]
    num_docs = len(chunks)
    avgdl = sum(len(dt) for dt in doc_tokens) / max(1, num_docs)

    df: dict[str, int] = {}
    for dt in doc_tokens:
        for term in set(dt):
            df[term] = df.get(term, 0) + 1

    scored: list[tuple[Chunk, float]] = []
    for chunk, dt in zip(chunks, doc_tokens):
        dl = len(dt)
        tf: dict[str, int] = {}
        for t in dt:
            tf[t] = tf.get(t, 0) + 1

        score = 0.0
        for q in query_terms:
            freq = tf.get(q, 0)
            if freq == 0:
                continue
            n_q = df.get(q, 0)
            idf = math.log(((num_docs - n_q + 0.5) / (n_q + 0.5)) + 1.0)
            denom = freq + k1 * (1.0 - b + b * (dl / max(1.0, avgdl)))
            score += idf * ((freq * (k1 + 1.0)) / max(1e-9, denom))
        scored.append((chunk, round(score, 6)))

    scored.sort(key=lambda item: (-item[1], item[0].chunk_id))
    return scored


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Structure-aware chunker and local Okapi BM25 retriever (Zero-API)."
    )
    parser.add_argument("--doc", required=True, help="Path to Markdown, HTML, or code file.")
    parser.add_argument("--query", default="", help="Query string for Okapi BM25 retrieval.")
    parser.add_argument("--top-k", type=int, default=3, help="Number of top chunks to return.")
    parser.add_argument("--max-chunk-tokens", type=int, default=450, help="Target max tokens per chunk.")
    parser.add_argument("--format", choices=["auto", "markdown", "html", "code"], default="auto")
    parser.add_argument("--json", action="store_true", help="Output JSON payload.")
    parser.add_argument("--chunks-only", action="store_true", help="Output all chunks without BM25 filtering.")
    args = parser.parse_args()

    doc_path = pathlib.Path(args.doc)
    if not doc_path.is_file():
        print(f"Error: Document not found: {doc_path}", file=sys.stderr)
        return 1

    raw_text = doc_path.read_text(encoding="utf-8")
    total_doc_tokens = estimate_tokens(raw_text)
    fmt = detect_format(doc_path, args.format)
    chunks = chunk_document(
        raw_text,
        doc_format=fmt,
        max_chunk_tokens=max(64, args.max_chunk_tokens),
        default_title=doc_path.name,
    )

    if args.chunks_only or not args.query.strip():
        payload = {
            "document": str(doc_path),
            "format": fmt,
            "total_doc_tokens": total_doc_tokens,
            "total_chunks": len(chunks),
            "chunks": [asdict(c) for c in chunks],
        }
        if args.json or args.chunks_only:
            print(json.dumps(payload, indent=2, ensure_ascii=False))
        else:
            print(f"Document: {doc_path} ({fmt}) | total_doc_tokens={total_doc_tokens} | chunks={len(chunks)}")
            for c in chunks:
                print(f"- [Chunk {c.chunk_id}] ({c.tokens} tok) {c.breadcrumb}")
        return 0

    ranked = rank_bm25(chunks, args.query)[: max(1, args.top_k)]
    retrieved_tokens = sum(c.tokens for c, _ in ranked)
    tokens_saved_pct = round(max(0.0, (1.0 - (retrieved_tokens / max(1, total_doc_tokens))) * 100.0), 2)

    results = []
    for c, score in ranked:
        item = asdict(c)
        item["bm25_score"] = score
        results.append(item)

    payload = {
        "document": str(doc_path),
        "format": fmt,
        "query": args.query,
        "total_doc_tokens": total_doc_tokens,
        "total_chunks": len(chunks),
        "top_k": len(results),
        "retrieved_tokens": retrieved_tokens,
        "tokens_saved_pct": tokens_saved_pct,
        "chunks": results,
    }

    if args.json:
        print(json.dumps(payload, indent=2, ensure_ascii=False))
    else:
        print(
            f"Document: {doc_path} | Query: {args.query!r} | "
            f"total_doc_tokens={total_doc_tokens} | retrieved_tokens={retrieved_tokens} | "
            f"tokens_saved={tokens_saved_pct}%"
        )
        print("-" * 72)
        for item in results:
            print(
                f"[Chunk {item['chunk_id']}] bm25={item['bm25_score']} | "
                f"tokens={item['tokens']} | breadcrumb={item['breadcrumb']}"
            )
            print(item["text"])
            print("-" * 72)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
