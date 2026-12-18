#!/usr/bin/env node
/**
 * Hybrid BM25 + Exact Symbol Match Reciprocal Rank Fusion (RRF) Reranker.
 * Node 26+ ESM type-stripping compatible (no enum, no namespace, no __dirname).
 */

import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

interface Chunk {
  chunkId: number;
  breadcrumb: string;
  text: string;
  tokens: number;
  hasCodeFence: boolean;
}

interface RankedChunk extends Chunk {
  bm25Score: number;
  bm25Rank: number;
  symbolScore: number;
  symbolRank: number;
  rrfScore: number;
}

interface CliArgs {
  doc: string;
  query: string;
  maxTokens: number;
  maxChunkTokens: number;
  topK: number;
  kRrf: number;
  json: boolean;
}

const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE_RE = /^\s*(`{3,}|~{3,})(.*)$/;

function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

function tokenizeTerms(text: string): string[] {
  const matches = text.match(/[A-Za-z0-9_]+/g) ?? [];
  const out: string[] = [];
  for (const raw of matches) {
    const low = raw.toLowerCase();
    out.push(low);
    if (raw.includes("_")) {
      for (const part of raw.split("_")) {
        const p = part.toLowerCase();
        if (p && p !== low) out.push(p);
      }
    }
    const camel = raw.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(" ");
    if (camel.length > 1) {
      for (const part of camel) {
        const p = part.toLowerCase();
        if (p && p !== low) out.push(p);
      }
    }
  }
  return out;
}

function chunkMarkdown(rawText: string, maxChunkTokens: number, defaultTitle: string): Chunk[] {
  const lines = rawText.split(/\r?\n/);
  const events: Array<{ kind: "heading" | "block" | "code"; level: number; content: string }> = [];
  let paraBuf: string[] = [];
  let fenceBuf: string[] = [];
  let fenceChar = "";
  let fenceLen = 0;

  const flushPara = (): void => {
    if (paraBuf.length > 0) {
      const block = paraBuf.join("\n").trim();
      if (block) events.push({ kind: "block", level: 0, content: block });
      paraBuf = [];
    }
  };

  for (const line of lines) {
    if (fenceChar) {
      fenceBuf.push(line);
      const mClose = line.match(FENCE_RE);
      if (mClose && mClose[1][0] === fenceChar && mClose[1].length >= fenceLen && !mClose[2].trim()) {
        events.push({ kind: "code", level: 0, content: fenceBuf.join("\n") });
        fenceBuf = [];
        fenceChar = "";
        fenceLen = 0;
      }
      continue;
    }

    const mOpen = line.match(FENCE_RE);
    if (mOpen) {
      flushPara();
      fenceChar = mOpen[1][0];
      fenceLen = mOpen[1].length;
      fenceBuf.push(line);
      continue;
    }

    const mHead = line.match(HEADING_RE);
    if (mHead) {
      flushPara();
      events.push({ kind: "heading", level: mHead[1].length, content: mHead[2].trim() });
      continue;
    }

    if (!line.trim()) {
      flushPara();
    } else {
      paraBuf.push(line);
    }
  }

  if (fenceBuf.length > 0) {
    events.push({ kind: "code", level: 0, content: fenceBuf.join("\n") });
  }
  flushPara();

  const headingStack: Array<{ level: number; title: string }> = [];
  const chunks: Chunk[] = [];
  let curBlocks: string[] = [];
  let curTokens = 0;
  let curBreadcrumb = defaultTitle;
  let curHasFence = false;

  const getBreadcrumb = (): string =>
    headingStack.length === 0 ? defaultTitle : headingStack.map((h) => h.title).join(" > ");

  const flushChunk = (): void => {
    if (curBlocks.length === 0) return;
    const body = curBlocks.join("\n\n").trim();
    if (body) {
      chunks.push({
        chunkId: chunks.length + 1,
        breadcrumb: curBreadcrumb,
        text: body,
        tokens: estimateTokens(`${curBreadcrumb}\n${body}`),
        hasCodeFence: curHasFence,
      });
    }
    curBlocks = [];
    curTokens = 0;
    curHasFence = false;
  };

  for (const ev of events) {
    if (ev.kind === "heading") {
      flushChunk();
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= ev.level) {
        headingStack.pop();
      }
      headingStack.push({ level: ev.level, title: ev.content });
      curBreadcrumb = getBreadcrumb();
      continue;
    }

    const blockTokens = estimateTokens(ev.content);
    const isFence = ev.kind === "code" || ev.content.includes("```") || ev.content.includes("~~~");

    if (curBlocks.length > 0 && curTokens + blockTokens > maxChunkTokens) {
      flushChunk();
      curBreadcrumb = getBreadcrumb();
    }

    if (curBlocks.length === 0) {
      curBreadcrumb = getBreadcrumb();
    }

    curBlocks.push(ev.content);
    curTokens += blockTokens;
    if (isFence) curHasFence = true;
  }

  flushChunk();
  return chunks;
}

function computeBm25Scores(chunks: Chunk[], query: string, k1 = 1.5, b = 0.75): number[] {
  const queryTerms = tokenizeTerms(query);
  if (chunks.length === 0 || queryTerms.length === 0) {
    return chunks.map(() => 0);
  }

  const docTerms = chunks.map((c) => tokenizeTerms(`${c.breadcrumb} ${c.text}`));
  const nDocs = chunks.length;
  const avgdl = docTerms.reduce((acc, t) => acc + t.length, 0) / Math.max(1, nDocs);

  const df = new Map<string, number>();
  for (const terms of docTerms) {
    const uniq = new Set(terms);
    for (const term of uniq) {
      df.set(term, (df.get(term) ?? 0) + 1);
    }
  }

  return docTerms.map((terms) => {
    const dl = terms.length;
    const tf = new Map<string, number>();
    for (const t of terms) {
      tf.set(t, (tf.get(t) ?? 0) + 1);
    }
    let score = 0;
    for (const q of queryTerms) {
      const freq = tf.get(q) ?? 0;
      if (freq === 0) continue;
      const nq = df.get(q) ?? 0;
      const idf = Math.log((nDocs - nq + 0.5) / (nq + 0.5) + 1.0);
      const denom = freq + k1 * (1 - b + b * (dl / Math.max(1, avgdl)));
      score += idf * ((freq * (k1 + 1)) / Math.max(1e-9, denom));
    }
    return Number(score.toFixed(6));
  });
}

function computeSymbolScores(chunks: Chunk[], query: string): number[] {
  const rawIdentifiers = query
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  const queryPhrase = query.trim().toLowerCase();

  return chunks.map((c) => {
    const lowerText = c.text.toLowerCase();
    const lowerCrumb = c.breadcrumb.toLowerCase();
    let score = 0;

    if (queryPhrase && lowerCrumb.includes(queryPhrase)) score += 6;
    if (queryPhrase && lowerText.includes(queryPhrase)) score += 4;

    for (const ident of rawIdentifiers) {
      const identLow = ident.toLowerCase();
      if (c.text.includes(ident)) score += 3;
      else if (lowerText.includes(identLow)) score += 1.5;

      if (c.breadcrumb.includes(ident)) score += 2.5;
      else if (lowerCrumb.includes(identLow)) score += 1.5;

      const joinedSnake = rawIdentifiers.join("_").toLowerCase();
      if (rawIdentifiers.length > 1 && lowerText.includes(joinedSnake)) {
        score += 3;
      }
    }
    return Number(score.toFixed(4));
  });
}

function rrfRerank(chunks: Chunk[], query: string, kRrf: number): RankedChunk[] {
  const bm25Scores = computeBm25Scores(chunks, query);
  const symbolScores = computeSymbolScores(chunks, query);

  const bm25Order = chunks
    .map((_, idx) => ({ idx, score: bm25Scores[idx] }))
    .sort((a, b) => b.score - a.score || a.idx - b.idx);
  const symbolOrder = chunks
    .map((_, idx) => ({ idx, score: symbolScores[idx] }))
    .sort((a, b) => b.score - a.score || a.idx - b.idx);

  const bm25RankMap = new Map<number, number>();
  bm25Order.forEach((item, pos) => bm25RankMap.set(item.idx, pos + 1));

  const symbolRankMap = new Map<number, number>();
  symbolOrder.forEach((item, pos) => symbolRankMap.set(item.idx, pos + 1));

  const ranked: RankedChunk[] = chunks.map((chunk, idx) => {
    const bm25Rank = bm25RankMap.get(idx) ?? chunks.length;
    const symbolRank = symbolRankMap.get(idx) ?? chunks.length;
    const rrfScore = Number((1 / (kRrf + bm25Rank) + 1 / (kRrf + symbolRank)).toFixed(6));
    return {
      ...chunk,
      bm25Score: bm25Scores[idx],
      bm25Rank,
      symbolScore: symbolScores[idx],
      symbolRank,
      rrfScore,
    };
  });

  ranked.sort((a, b) => b.rrfScore - a.rrfScore || a.chunkId - b.chunkId);
  return ranked;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    doc: "",
    query: "",
    maxTokens: 800,
    maxChunkTokens: 450,
    topK: 5,
    kRrf: 60,
    json: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--doc" && argv[i + 1]) args.doc = argv[++i];
    else if (flag === "--query" && argv[i + 1]) args.query = argv[++i];
    else if (flag === "--max-tokens" && argv[i + 1]) args.maxTokens = Number(argv[++i]);
    else if (flag === "--max-chunk-tokens" && argv[i + 1]) args.maxChunkTokens = Number(argv[++i]);
    else if (flag === "--top-k" && argv[i + 1]) args.topK = Number(argv[++i]);
    else if (flag === "--k-rrf" && argv[i + 1]) args.kRrf = Number(argv[++i]);
    else if (flag === "--json") args.json = true;
  }
  return args;
}

function main(): number {
  const scriptPath = fileURLToPath(import.meta.url);
  const args = parseArgs(process.argv.slice(2));

  if (!args.doc || !args.query) {
    console.error(`Usage: node ${basename(scriptPath)} --doc <path> --query "<terms>" [--max-tokens 800] [--top-k 5] [--json]`);
    return 1;
  }

  const docPath = resolve(args.doc);
  const rawText = readFileSync(docPath, "utf-8");
  const totalDocTokens = estimateTokens(rawText);
  const chunks = chunkMarkdown(rawText, Math.max(64, args.maxChunkTokens), basename(docPath));
  const ranked = rrfRerank(chunks, args.query, Math.max(1, args.kRrf));

  const selected: RankedChunk[] = [];
  let usedTokens = 0;
  for (const item of ranked) {
    if (selected.length >= Math.max(1, args.topK)) break;
    if (usedTokens + item.tokens > args.maxTokens && selected.length > 0) continue;
    if (item.tokens <= args.maxTokens || selected.length === 0) {
      selected.push(item);
      usedTokens += item.tokens;
    }
  }

  const tokensSavedPct = Number(
    Math.max(0, (1 - usedTokens / Math.max(1, totalDocTokens)) * 100).toFixed(2)
  );

  const output = {
    document: args.doc,
    query: args.query,
    total_doc_tokens: totalDocTokens,
    total_chunks: chunks.length,
    max_tokens: args.maxTokens,
    selected_tokens: usedTokens,
    tokens_saved_pct: tokensSavedPct,
    selected_chunks: selected,
  };

  if (args.json) {
    console.log(JSON.stringify(output, null, 2));
  } else {
    console.log(
      `RRF Hybrid Reranker | doc=${args.doc} | query="${args.query}" | ` +
        `total_doc_tokens=${totalDocTokens} | selected_tokens=${usedTokens}/${args.maxTokens} | ` +
        `tokens_saved=${tokensSavedPct}%`
    );
    console.log("-".repeat(72));
    for (const c of selected) {
      console.log(
        `[Chunk ${c.chunkId}] rrf=${c.rrfScore} (bm25=#${c.bm25Rank}:${c.bm25Score}, symbol=#${c.symbolRank}:${c.symbolScore}) | ` +
          `tokens=${c.tokens} | breadcrumb=${c.breadcrumb}`
      );
      console.log(c.text);
      console.log("-".repeat(72));
    }
  }
  return 0;
}

process.exitCode = main();
