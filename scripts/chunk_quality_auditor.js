#!/usr/bin/env node
/**
 * Chunk Quality Auditor CLI
 * Audits chunks for broken/unclosed code fences and token ceiling compliance.
 */

import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";

const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE_RE = /^\s*(`{3,}|~{3,})(.*)$/;

function estimateTokens(text) {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

function chunkMarkdown(rawText, maxChunkTokens, defaultTitle) {
  const lines = rawText.split(/\r?\n/);
  const events = [];
  let paraBuf = [];
  let fenceBuf = [];
  let fenceChar = "";
  let fenceLen = 0;

  const flushPara = () => {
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

    if (!line.trim()) flushPara();
    else paraBuf.push(line);
  }

  if (fenceBuf.length > 0) {
    events.push({ kind: "code", level: 0, content: fenceBuf.join("\n") });
  }
  flushPara();

  const headingStack = [];
  const chunks = [];
  let curBlocks = [];
  let curTokens = 0;
  let curBreadcrumb = defaultTitle;

  const getBreadcrumb = () =>
    headingStack.length === 0 ? defaultTitle : headingStack.map((h) => h.title).join(" > ");

  const flushChunk = () => {
    if (curBlocks.length === 0) return;
    const body = curBlocks.join("\n\n").trim();
    if (body) {
      chunks.push({
        chunk_id: chunks.length + 1,
        breadcrumb: curBreadcrumb,
        text: body,
        tokens: estimateTokens(`${curBreadcrumb}\n${body}`),
      });
    }
    curBlocks = [];
    curTokens = 0;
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
    if (curBlocks.length > 0 && curTokens + blockTokens > maxChunkTokens) {
      flushChunk();
      curBreadcrumb = getBreadcrumb();
    }
    if (curBlocks.length === 0) curBreadcrumb = getBreadcrumb();
    curBlocks.push(ev.content);
    curTokens += blockTokens;
  }

  flushChunk();
  return chunks;
}

function hasBrokenCodeFence(text) {
  const lines = text.split(/\r?\n/);
  let fenceChar = "";
  let fenceLen = 0;
  for (const line of lines) {
    const m = line.match(FENCE_RE);
    if (!m) continue;
    const marker = m[1];
    const trailing = m[2].trim();
    if (!fenceChar) {
      fenceChar = marker[0];
      fenceLen = marker.length;
    } else if (marker[0] === fenceChar && marker.length >= fenceLen && !trailing) {
      fenceChar = "";
      fenceLen = 0;
    }
  }
  return fenceChar !== "";
}

function parseArgs(argv) {
  const args = { doc: "", chunksJson: "", maxTokens: 450, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--doc" && argv[i + 1]) args.doc = argv[++i];
    else if (flag === "--chunks-json" && argv[i + 1]) args.chunksJson = argv[++i];
    else if (flag === "--max-tokens" && argv[i + 1]) args.maxTokens = Number(argv[++i]);
    else if (flag === "--json") args.json = true;
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.doc && !args.chunksJson) {
    console.error("Usage: node chunk_quality_auditor.js (--doc <path> | --chunks-json <path>) [--max-tokens 450] [--json]");
    return 1;
  }

  let chunks = [];
  if (args.chunksJson) {
    const parsed = JSON.parse(readFileSync(resolve(args.chunksJson), "utf-8"));
    chunks = Array.isArray(parsed) ? parsed : parsed.chunks ?? [];
  } else {
    const docPath = resolve(args.doc);
    const raw = readFileSync(docPath, "utf-8");
    chunks = chunkMarkdown(raw, args.maxTokens, basename(docPath));
  }

  const failures = [];
  for (const c of chunks) {
    const id = c.chunk_id ?? c.chunkId ?? "?";
    const text = c.text ?? "";
    const tokens = c.tokens ?? estimateTokens(text);
    const brokenFence = hasBrokenCodeFence(text);
    const overLimit = tokens > args.maxTokens;
    if (brokenFence || overLimit) {
      failures.push({
        chunk_id: id,
        breadcrumb: c.breadcrumb ?? "",
        tokens,
        max_tokens: args.maxTokens,
        broken_code_fence: brokenFence,
        exceeds_token_ceiling: overLimit,
      });
    }
  }

  const report = {
    status: failures.length === 0 ? "PASS" : "FAIL",
    total_chunks: chunks.length,
    max_tokens: args.maxTokens,
    broken_fence_count: failures.filter((f) => f.broken_code_fence).length,
    ceiling_violation_count: failures.filter((f) => f.exceeds_token_ceiling).length,
    failures,
  };

  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `Chunk Quality Audit: ${report.status} | chunks=${report.total_chunks} | ` +
        `broken_fences=${report.broken_fence_count} | ceiling_violations=${report.ceiling_violation_count} (max=${args.maxTokens})`
    );
    for (const f of failures) {
      console.log(
        `  FAIL [Chunk ${f.chunk_id}] tokens=${f.tokens}/${f.max_tokens} broken_fence=${f.broken_code_fence} breadcrumb=${f.breadcrumb}`
      );
    }
  }

  return failures.length === 0 ? 0 : 1;
}

process.exitCode = main();
