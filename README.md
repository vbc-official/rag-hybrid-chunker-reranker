# RAG Hybrid Chunker & Reranker

**Zero-API structure-aware document chunker, local Okapi BM25 retriever, and Reciprocal Rank Fusion (RRF) hybrid reranker saving 85-95% document context tokens.**

**Bộ chia chunk theo cấu trúc không cần API, truy xuất Okapi BM25 nội bộ và xếp hạng lại lai RRF giúp tiết kiệm 85-95% token ngữ cảnh tài liệu.**

---

## English Overview

Large manuals, API specifications, HTML docs, and source files quickly exhaust LLM context windows when pasted in full. Naive fixed-character splitting breaks code fences, drops parent section headings, and loses exact symbol matches.

`rag-hybrid-chunker-reranker` solves this locally with zero external API keys, zero embedding downloads, and zero vector database setup:

- **Structure-Aware Chunking (`scripts/heading_aware_chunker.py`)**: Parses Markdown, HTML, and code files using Python 3.12 standard library only. Preserves hierarchical heading breadcrumbs (`H1 > H2 > H3`) and keeps fenced code blocks (` ``` ` / `~~~`) intact across chunk boundaries.
- **Local Okapi BM25 Retrieval**: Scores chunks against a query using tuned Okapi BM25 (`k1=1.5`, `b=0.75`) and reports exact `% tokens saved` compared to the full document.
- **Hybrid RRF Reranker (`scripts/rrf_hybrid_reranker.ts`)**: Runs natively on Node 26+ ESM type-stripping. Combines Okapi BM25 rank with exact identifier/symbol match rank via Reciprocal Rank Fusion (`1 / (k + rank)`) and packs top results within a strict `--max-tokens` budget.
- **Chunk Quality Auditor (`scripts/chunk_quality_auditor.js`)**: Audits generated chunks for unclosed/broken code fences and token ceiling compliance before feeding context to an agent.
- **Cross-Platform Wrappers**: Includes `scripts/run_rag_chunker.sh` (Bash) and `scripts/Invoke-RagChunker.ps1` (PowerShell).

### Quick Start

```bash
# 1. Chunk and retrieve top-K with Okapi BM25 (Python 3.12 stdlib)
python scripts/heading_aware_chunker.py --doc templates/sample-long-manual.md --query "retry backoff" --top-k 3

# 2. Hybrid BM25 + exact symbol RRF reranking within token budget (Node 26+)
node scripts/rrf_hybrid_reranker.ts --doc templates/sample-long-manual.md --query "retry backoff" --max-tokens 600

# 3. Audit chunk quality (code fence integrity and token ceiling)
node scripts/chunk_quality_auditor.js --doc templates/sample-long-manual.md --max-tokens 450
```

---

## Tổng quan Tiếng Việt

Tài liệu kỹ thuật dài, đặc tả API, trang HTML và mã nguồn rất dễ làm tràn cửa sổ ngữ cảnh (context window) của LLM nếu nạp toàn bộ. Cách cắt chuỗi theo độ dài cố định thường làm gãy khối mã (code fence), mất ngữ cảnh tiêu đề cha và bỏ sót tên hàm/biến chính xác.

`rag-hybrid-chunker-reranker` xử lý hoàn toàn nội bộ với 0 API bên ngoài, không cần tải model embedding và không cần vector database:

- **Chia chunk theo cấu trúc (`scripts/heading_aware_chunker.py`)**: Dùng hoàn toàn thư viện chuẩn Python 3.12 cho Markdown, HTML và mã nguồn. Giữ nguyên breadcrumb tiêu đề cha (`H1 > H2 > H3`) và bảo toàn khối code fence (` ``` ` / `~~~`) không bị cắt ngang.
- **Truy xuất Okapi BM25 nội bộ**: Chấm điểm các chunk theo truy vấn bằng Okapi BM25 (`k1=1.5`, `b=0.75`) và thống kê chính xác tỷ lệ `% tokens saved` so với toàn văn bản.
- **Xếp hạng lại lai RRF (`scripts/rrf_hybrid_reranker.ts`)**: Chạy trực tiếp trên Node 26+ ESM type-stripping. Kết hợp thứ hạng BM25 với thứ hạng khớp chính xác định danh/ký hiệu bằng Reciprocal Rank Fusion (`1 / (k + rank)`), đồng thời gói gọn kết quả trong giới hạn `--max-tokens`.
- **Kiểm định chất lượng chunk (`scripts/chunk_quality_auditor.js`)**: Kiểm tra lỗi hở code fence và tuân thủ trần token trước khi đưa vào prompt.
- **Script điều phối đa nền tảng**: Hỗ trợ `scripts/run_rag_chunker.sh` (Bash) và `scripts/Invoke-RagChunker.ps1` (PowerShell).

---

## Repository Layout

```text
rag-hybrid-chunker-reranker/
├── assets/
│   └── icon.svg
├── references/
│   ├── bm25-rrf-zero-api-retrieval.md
│   └── structure-aware-chunking-guide.md
├── scripts/
│   ├── Invoke-RagChunker.ps1
│   ├── chunk_quality_auditor.js
│   ├── heading_aware_chunker.py
│   ├── rrf_hybrid_reranker.ts
│   └── run_rag_chunker.sh
├── skills/
│   └── rag-hybrid-chunker-reranker/
│       └── SKILL.md
├── templates/
│   ├── sample-long-manual.md
│   └── sample-queries.json
├── .gitattributes
├── .gitignore
├── LICENSE
├── plugin.json
├── README.md
└── SKILL.md
```

## References

- [Structure-Aware Chunking Guide](references/structure-aware-chunking-guide.md)
- [BM25 & RRF Zero-API Retrieval](references/bm25-rrf-zero-api-retrieval.md)

## License

MIT License - Copyright (c) 2026 VBC. See [LICENSE](LICENSE).
