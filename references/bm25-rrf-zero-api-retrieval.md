# BM25 & RRF Zero-API Retrieval / Truy xuất BM25 & RRF không cần API

## 1. Local Okapi BM25

Given a query `Q` tokenized into terms `q_1, ..., q_n` and a corpus of `N` chunks with average token length `avgdl`, the Okapi BM25 score of chunk `D` is:

```text
BM25(D, Q) = sum_{i=1..n} IDF(q_i) * (f(q_i, D) * (k1 + 1)) / (f(q_i, D) + k1 * (1 - b + b * |D| / avgdl))
```

Where:
- `k1 = 1.5` controls term-frequency saturation.
- `b = 0.75` controls document-length normalization.
- `IDF(q_i) = ln((N - n(q_i) + 0.5) / (n(q_i) + 0.5) + 1.0)` ensures positive weights even on small single-document chunk sets.

## 2. Exact Identifier & Symbol Matching

Pure BM25 treats `calculateBackoffMs` or `ERR_RATE_LIMIT_429` as single tokens or splits them uniformly. Our hybrid reranker (`scripts/rrf_hybrid_reranker.ts`) computes a dedicated **Symbol Match Score**:

- Exact substring / identifier match in chunk text or heading breadcrumb.
- CamelCase and snake_case split matching (e.g., `retry backoff` matches `computeRetryBackoff` and `retry_backoff_ms`).
- Higher weight for matches inside `breadcrumb` or fenced code blocks.

## 3. Reciprocal Rank Fusion (RRF)

Instead of normalizing incompatible raw score scales (BM25 floats vs. symbol hit counts), RRF fuses the **rankings** from both signals:

```text
RRF(d) = 1 / (k_rrf + rank_bm25(d)) + 1 / (k_rrf + rank_symbol(d))
```

Default `k_rrf = 60` dampens outlier ranks while rewarding chunks that rank highly in both lexical relevance and exact symbol precision.

## 4. Token Budget Packing (`--max-tokens`)

After sorting chunks by descending RRF score, the reranker greedily packs chunks whose cumulative estimated tokens stay within `--max-tokens`. It then reports:

- `total_doc_tokens`: estimated tokens of the full source document.
- `selected_tokens`: estimated tokens of the packed chunks.
- `tokens_saved_pct`: `(1 - selected_tokens / total_doc_tokens) * 100`.

For typical 5-30 KB technical manuals, selecting top 2-4 chunks yields **85-95% token savings** while preserving exact code examples and heading context.
