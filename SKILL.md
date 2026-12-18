---
name: rag-hybrid-chunker-reranker
description: Zero-API structure-aware chunking, local Okapi BM25 retrieval, and RRF hybrid reranking saving 85-95% document tokens. | Chia chunk theo cấu trúc không cần API, truy xuất Okapi BM25 nội bộ và xếp hạng lại lai RRF tiết kiệm 85-95% token tài liệu.
---

# RAG Hybrid Chunker & Reranker

> **Language Rule / Quy tắc ngôn ngữ:** Respond in the user's language (English or Vietnamese). Keep CLI flags, file paths, symbol names, and code identifiers verbatim.

## When to Activate / Khi nào kích hoạt

- Reading or querying long Markdown manuals, API docs, HTML pages, or source code files where pasting the full file would waste context tokens.
- Needing structure-preserving chunks with parent heading breadcrumbs (`H1 > H2 > H3`) and unbroken fenced code blocks.
- Needing deterministic, zero-API local retrieval combining Okapi BM25 lexical relevance with exact identifier/symbol matching via Reciprocal Rank Fusion (RRF).
- Auditing chunk outputs for broken code fences or token budget overruns.

## Core Workflow / Quy trình chuẩn

### 1. Structure-Aware Chunking + Okapi BM25 (Python 3.12 stdlib)

Run `scripts/heading_aware_chunker.py` to split a document while preserving heading breadcrumbs and intact code fences, then retrieve top-K chunks with Okapi BM25:

```bash
python scripts/heading_aware_chunker.py --doc <path> --query "<terms>" --top-k 3 --max-chunk-tokens 450
```

Add `--json` for machine-readable output containing `total_doc_tokens`, `retrieved_tokens`, `tokens_saved_pct`, and `chunks[]`.

### 2. Hybrid BM25 + Exact Symbol RRF Reranking (Node 26+ ESM TypeScript)

Run `scripts/rrf_hybrid_reranker.ts` when queries include exact function names, error codes, config keys, or technical terms:

```bash
node scripts/rrf_hybrid_reranker.ts --doc <path> --query "<terms_or_symbols>" --max-tokens 800 --top-k 5
```

RRF fuses:
1. Okapi BM25 rank (`k1=1.5`, `b=0.75`)
2. Exact identifier/symbol match rank (case-insensitive + camelCase/snake_case token boundary bonus)

Formula: `score(d) = 1 / (k_rrf + rank_bm25) + 1 / (k_rrf + rank_symbol)` with default `k_rrf = 60`, selecting top chunks that fit within `--max-tokens`.

### 3. Chunk Quality Audit (Node.js CLI)

Validate that no chunk has an unclosed code fence and every chunk obeys the token ceiling:

```bash
node scripts/chunk_quality_auditor.js --doc <path> --max-tokens 450
```

Exits with status `0` if all chunks pass, or `1` with per-chunk diagnostics if any fence is broken or any chunk exceeds `--max-tokens`.

### 4. Unified Cross-Platform Runners

- **Bash**: `bash scripts/run_rag_chunker.sh --doc <path> --query "<terms>" --max-tokens 800`
- **PowerShell**: `.\scripts\Invoke-RagChunker.ps1 -Doc <path> -Query "<terms>" -MaxTokens 800`

## Guardrails / Nguyên tắc an toàn

- Never split inside a fenced code block (` ``` ` or `~~~`) unless a single atomic fence itself exceeds the hard ceiling, in which case flag it in the quality auditor.
- Always preserve heading breadcrumbs (`breadcrumb` field) so isolated chunks remain self-explanatory.
- Enforce `--max-tokens` strictly when assembling context for downstream LLM prompts.
- Read [references/structure-aware-chunking-guide.md](references/structure-aware-chunking-guide.md) and [references/bm25-rrf-zero-api-retrieval.md](references/bm25-rrf-zero-api-retrieval.md) for algorithm details and tuning parameters.
