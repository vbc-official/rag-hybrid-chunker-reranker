# Structure-Aware Chunking Guide / Hướng dẫn chia chunk theo cấu trúc

## 1. Why Structure-Aware Chunking Matters

Fixed-size character or token chunkers create three failure modes on technical documents:

1. **Broken Code Fences**: A `500`-token window cuts a Python or TypeScript snippet in half, leaving an unclosed ```` ``` ```` block that confuses downstream parsers and LLMs.
2. **Orphaned Context**: A subsection explaining `maxRetries` loses its parent `## Retry Policy` heading, making the chunk ambiguous.
3. **HTML/Code Noise**: Raw HTML tags or ungrouped lines dilute lexical term frequency.

## 2. Atomic Block Rules

Our chunker (`scripts/heading_aware_chunker.py`) parses input into **atomic blocks** before packing them into chunks:

- **Markdown**:
  - ATX headings (`#`, `##`, `###`, ...): update a heading stack `[(level, title), ...]`.
  - Fenced code blocks (` ``` ` or `~~~` with matching length and character): treated as indivisible atomic blocks.
  - Paragraphs, lists, blockquotes, and tables: grouped by blank lines and packed up to `--max-chunk-tokens`.
- **HTML**:
  - Strips `<script>` and `<style>` blocks, extracts heading tags (`<h1>` through `<h6>`) into the breadcrumb stack, and converts block elements (`<p>`, `<pre>`, `<code>`, `<li>`, `<section>`) into clean text blocks.
- **Source Code (`.py`, `.ts`, `.js`, `.go`, `.rs`, etc.)**:
  - Splits on top-level `def `, `async def `, `class `, `function `, `export `, `interface `, `type ` boundaries while tracking module/class breadcrumbs.

## 3. Breadcrumb Injection

Every chunk carries a `breadcrumb` string such as:

```text
Service Resilience > Retry & Backoff Policy > Exponential Backoff with Jitter
```

When tokenizing for BM25 or rendering for an LLM, the breadcrumb is prepended to the chunk text so both retrieval and generation see the exact hierarchy.

## 4. Token Estimation

To remain 100% zero-API and dependency-free, token counts are estimated deterministically using a fast BPE-aligned heuristic: `max(1, ceil(len(text) / 4))` combined with word/punctuation boundary counting. This keeps chunk sizes predictable across GPT, Claude, and Gemini tokenizers without external tokenizer downloads.
