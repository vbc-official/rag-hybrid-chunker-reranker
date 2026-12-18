<#
.SYNOPSIS
Run structure-aware chunking, Okapi BM25 retrieval, RRF hybrid reranking, and chunk quality auditing.

.DESCRIPTION
Cross-platform PowerShell wrapper for heading_aware_chunker.py, rrf_hybrid_reranker.ts, and chunk_quality_auditor.js.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Doc,

    [Parameter(Mandatory = $false)]
    [string]$Query = "",

    [Parameter(Mandatory = $false)]
    [int]$MaxTokens = 800,

    [Parameter(Mandatory = $false)]
    [int]$MaxChunkTokens = 450,

    [Parameter(Mandatory = $false)]
    [int]$TopK = 3,

    [Parameter(Mandatory = $false)]
    [ValidateSet("bm25", "rrf", "audit", "all")]
    [string]$Mode = "all",

    [Parameter(Mandatory = $false)]
    [switch]$Json
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$pythonCmd = if (Get-Command python -ErrorAction SilentlyContinue) { "python" } else { "python3" }

if ($Mode -eq "bm25" -or $Mode -eq "all") {
    if ($Query) {
        $pyArgs = @(
            (Join-Path $scriptDir "heading_aware_chunker.py"),
            "--doc", $Doc,
            "--query", $Query,
            "--top-k", $TopK.ToString(),
            "--max-chunk-tokens", $MaxChunkTokens.ToString()
        )
        if ($Json) { $pyArgs += "--json" }
        & $pythonCmd @pyArgs
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
}

if ($Mode -eq "rrf" -or $Mode -eq "all") {
    if ($Query) {
        $tsArgs = @(
            (Join-Path $scriptDir "rrf_hybrid_reranker.ts"),
            "--doc", $Doc,
            "--query", $Query,
            "--max-tokens", $MaxTokens.ToString(),
            "--max-chunk-tokens", $MaxChunkTokens.ToString(),
            "--top-k", $TopK.ToString()
        )
        if ($Json) { $tsArgs += "--json" }
        & node @tsArgs
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
}

if ($Mode -eq "audit" -or $Mode -eq "all") {
    $auditArgs = @(
        (Join-Path $scriptDir "chunk_quality_auditor.js"),
        "--doc", $Doc,
        "--max-tokens", $MaxChunkTokens.ToString()
    )
    if ($Json) { $auditArgs += "--json" }
    & node @auditArgs
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
