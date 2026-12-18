# CloudGateway SDK v4 Engineering Manual

## 1. Architecture Overview

CloudGateway SDK v4 provides a deterministic transport layer for high-throughput microservice communication. Every request flows through four pipeline stages: serialization, authentication signing, transport execution, and telemetry emission.

### 1.1 Pipeline Stages

1. **Request Serializer**: Validates payload schemas, enforces UTF-8 normalization, and compresses bodies larger than 16 KB using zstd.
2. **Signer Middleware**: Attaches HMAC-SHA256 request signatures with a 30-second clock-skew tolerance window.
3. **Transport Pool**: Reuses HTTP/2 multiplexed connections across worker threads to minimize TLS handshake overhead.
4. **Telemetry Hook**: Emits structured latency histograms and status counters without blocking the hot path.

### 1.2 Supported Runtimes

The SDK targets Node.js 22+ (native ESM) and Python 3.12+. All configuration objects are immutable once the client instance is initialized.

```json
{
  "serviceName": "orders-api",
  "region": "ap-southeast-1",
  "timeoutMs": 5000,
  "http2": true,
  "compressionThresholdBytes": 16384
}
```

## 2. Authentication and Token Rotation

Requests authenticate using short-lived bearer tokens signed by the internal identity broker. Tokens expire after 900 seconds and are refreshed proactively at 80% of their lifetime.

### 2.1 Zero-Downtime Key Rollover

The identity broker publishes two active public keys (`kid_primary` and `kid_secondary`). Clients cache the JWKS document for up to 300 seconds and automatically re-fetch if an unknown `kid` header appears in a response.

```python
def refresh_token_if_needed(token_state: dict, now_epoch: float) -> bool:
    expires_at = token_state["expires_at"]
    issued_at = token_state["issued_at"]
    refresh_threshold = issued_at + (expires_at - issued_at) * 0.8
    return now_epoch >= refresh_threshold
```

### 2.2 Signature Verification Headers

Every outbound request must include `X-Gateway-Timestamp`, `X-Gateway-Nonce`, and `X-Gateway-Signature`. Replay protection rejects any nonce seen within the last 5 minutes.

## 3. Connection Pooling and Keep-Alive

Maintaining persistent connections avoids TCP slow-start penalties. By default, each worker maintains up to 64 concurrent streams per upstream host.

### 3.1 Pool Sizing Guidelines

- Set `maxSockets` to `2 * expectedConcurrency` for I/O-bound services.
- Set `keepAliveMs` to `60000` when running behind a Layer-4 load balancer with a 90-second idle timeout.
- Enable `tcpNoDelay` to disable Nagle's algorithm for small RPC payloads.

### 3.2 Idle Connection Eviction

Connections idle for longer than `idleTimeoutMs` are closed gracefully via `GOAWAY` frames so in-flight streams finish without `ECONNRESET` errors.

## 4. Rate Limiting and Quota Management

Upstream services enforce token-bucket rate limits per tenant. Exceeding the bucket capacity returns HTTP `429 Too Many Requests` along with a `Retry-After` header.

### 4.1 Client-Side Token Bucket

To prevent thundering herds, enable the client-side smoother before requests hit the network:

```typescript
export interface RateLimiterConfig {
  requestsPerSecond: number;
  burstCapacity: number;
  queueTimeoutMs: number;
}

export function canAcquireToken(tokens: number, cost: number): boolean {
  return tokens >= cost;
}
```

### 4.2 Tenant Isolation

Never share a single rate-limiter bucket across multi-tenant workloads. Partition buckets by `tenantId` so a noisy neighbor cannot starve other tenants.

## 5. Retry and Backoff Policy

Transient network blips, upstream rolling deployments, and HTTP `503` or `429` responses should be retried automatically using **exponential backoff with full jitter**.

### 5.1 Retry Eligibility Rules

Only idempotent operations (`GET`, `HEAD`, `PUT`, `DELETE`) or `POST` requests carrying an explicit `Idempotency-Key` header are eligible for automatic retry. Non-idempotent mutations without an idempotency key must fail fast.

Retryable status codes:
- `408 Request Timeout`
- `429 Too Many Requests`
- `500 Internal Server Error`
- `502 Bad Gateway`
- `503 Service Unavailable`
- `504 Gateway Timeout`

### 5.2 Exponential Backoff with Full Jitter

Fixed-interval retries synchronize client traffic and cause cascading outages. Instead, compute the delay using `computeRetryBackoff`:

```python
import random

def compute_retry_backoff(
    attempt: int,
    base_delay_ms: int = 100,
    max_delay_ms: int = 10000,
) -> float:
    """Compute full-jitter exponential retry backoff in milliseconds."""
    exp_cap = min(max_delay_ms, base_delay_ms * (2 ** attempt))
    return random.uniform(0, exp_cap)
```

When the server returns a `Retry-After` header (in seconds), honor `max(retry_after_ms, computed_backoff_ms)` so the client never violates upstream quota windows.

### 5.3 Retry Budget Cap

To protect downstream latency SLAs, cap total retry attempts at `maxRetries = 3` and enforce a per-request deadline (`totalTimeoutMs = 15000`). If the remaining deadline is smaller than the next backoff sleep, abort immediately and surface `ERR_DEADLINE_EXCEEDED`.

## 6. Circuit Breaker State Machine

When an upstream dependency experiences sustained failures, retrying every request wastes threads. The circuit breaker trips open to fail fast and give the upstream time to recover.

### 6.1 States and Transitions

- **CLOSED**: Normal traffic flows. Rolling window tracks error ratio over the last 60 seconds.
- **OPEN**: Requests fail immediately with `ERR_CIRCUIT_OPEN` for `cooldownMs` (default `30000`).
- **HALF_OPEN**: Allows up to 3 probe requests. If all 3 succeed, transitions back to `CLOSED`; if any fails, returns to `OPEN`.

```typescript
export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export function nextCircuitState(
  current: CircuitState,
  errorRate: number,
  threshold: number
): CircuitState {
  if (current === "CLOSED" && errorRate >= threshold) {
    return "OPEN";
  }
  return current;
}
```

## 7. Response Caching and Stale-While-Revalidate

Read-heavy endpoints benefit from an in-memory LRU cache keyed by `(method, url, varyHeaders)`.

### 7.1 Cache Directives

Respect `Cache-Control: max-age` and `stale-while-revalidate`. Serve stale entries up to 60 seconds while refreshing asynchronously in the background.

### 7.2 Cache Invalidation

Mutations (`POST`, `PUT`, `PATCH`, `DELETE`) automatically invalidate matching resource prefixes in the local LRU store.

## 8. Observability, Tracing, and Metrics

Every request creates an OpenTelemetry span (`http.client.request`) with attributes `http.method`, `http.status_code`, `net.peer.name`, and `retry.attempt`.

### 8.1 Structured Log Fields

Emit JSON logs with `traceId`, `spanId`, `latencyMs`, and `errorCode`. Never log raw `Authorization` headers, cookies, or PII fields.

### 8.2 Health Check Probes

Expose `/healthz` for liveness (process responsive) and `/readyz` for readiness (upstream pool initialized and JWKS cache warm).

## 9. Error Code Reference

| Error Code | HTTP Status | Meaning | Recommended Action |
| :--- | :--- | :--- | :--- |
| `ERR_AUTH_EXPIRED` | 401 | Bearer token expired | Refresh token via broker |
| `ERR_RATE_LIMIT_429` | 429 | Tenant quota exceeded | Apply retry backoff |
| `ERR_CIRCUIT_OPEN` | 503 | Circuit breaker tripped | Serve cached fallback |
| `ERR_DEADLINE_EXCEEDED` | 504 | Request budget exhausted | Inspect upstream latency |
| `ERR_SCHEMA_INVALID` | 400 | Payload validation failed | Fix client request body |
