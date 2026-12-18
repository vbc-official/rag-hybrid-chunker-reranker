#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOC=""
QUERY=""
MAX_TOKENS="800"
MAX_CHUNK_TOKENS="450"
TOP_K="3"
MODE="all"
JSON_FLAG=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --doc) DOC="$2"; shift 2 ;;
    --query) QUERY="$2"; shift 2 ;;
    --max-tokens) MAX_TOKENS="$2"; shift 2 ;;
    --max-chunk-tokens) MAX_CHUNK_TOKENS="$2"; shift 2 ;;
    --top-k) TOP_K="$2"; shift 2 ;;
    --mode) MODE="$2"; shift 2 ;;
    --json) JSON_FLAG="--json"; shift ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -z "$DOC" ]]; then
  echo "Usage: $0 --doc <path> [--query <terms>] [--max-tokens 800] [--top-k 3] [--mode bm25|rrf|audit|all] [--json]" >&2
  exit 1
fi

PYTHON_BIN="python3"
if ! command -v "$PYTHON_BIN" >/dev/null 2>&1; then
  PYTHON_BIN="python"
fi

if [[ "$MODE" == "bm25" || "$MODE" == "all" ]]; then
  if [[ -n "$QUERY" ]]; then
    "$PYTHON_BIN" "$SCRIPT_DIR/heading_aware_chunker.py" \
      --doc "$DOC" \
      --query "$QUERY" \
      --top-k "$TOP_K" \
      --max-chunk-tokens "$MAX_CHUNK_TOKENS" \
      ${JSON_FLAG:+"$JSON_FLAG"}
  fi
fi

if [[ "$MODE" == "rrf" || "$MODE" == "all" ]]; then
  if [[ -n "$QUERY" ]]; then
    node "$SCRIPT_DIR/rrf_hybrid_reranker.ts" \
      --doc "$DOC" \
      --query "$QUERY" \
      --max-tokens "$MAX_TOKENS" \
      --max-chunk-tokens "$MAX_CHUNK_TOKENS" \
      --top-k "$TOP_K" \
      ${JSON_FLAG:+"$JSON_FLAG"}
  fi
fi

if [[ "$MODE" == "audit" || "$MODE" == "all" ]]; then
  node "$SCRIPT_DIR/chunk_quality_auditor.js" \
    --doc "$DOC" \
    --max-tokens "$MAX_CHUNK_TOKENS" \
    ${JSON_FLAG:+"$JSON_FLAG"}
fi
