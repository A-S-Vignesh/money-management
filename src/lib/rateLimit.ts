// lib/rateLimit.ts
//
// Fixed-window rate limiter with two backends:
//
//   • Shared (Upstash Redis REST) when UPSTASH_REDIS_REST_URL and
//     UPSTASH_REDIS_REST_TOKEN are set. This is the one that actually limits
//     anything on Vercel: every serverless instance shares the same counters.
//   • In-memory Map otherwise (local dev, or as a fallback if Upstash is
//     unreachable). Per-instance only — on serverless it resets on every cold
//     start, so treat it as a dev convenience, not protection.
//
// Usage:
//   const result = await rateLimit(`u:${userId}:write`, { limit: 60, windowMs: 60_000 });
//   if (!result.allowed) return new Response("Too Many Requests", { status: 429 });

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

// Hard cap on distinct keys. An attacker rotating a spoofed X-Forwarded-For
// (see proxy.ts) can otherwise mint an unbounded number of buckets faster than
// the once-a-minute sweep reclaims them, growing this Map until the process
// OOMs. When the cap is hit we sweep expired entries and, if still over,
// evict the soonest-to-expire keys.
const MAX_BUCKETS = 50_000;

function evictExpiredAndOverflow(now: number) {
  for (const [k, b] of buckets) {
    if (b.resetAt <= now) buckets.delete(k);
  }
  if (buckets.size <= MAX_BUCKETS) return;
  // Still over after pruning expired — drop the entries that reset soonest
  // until we're back under the cap.
  const byReset = [...buckets.entries()].sort(
    (a, b) => a[1].resetAt - b[1].resetAt,
  );
  for (const [k] of byReset) {
    if (buckets.size <= MAX_BUCKETS) break;
    buckets.delete(k);
  }
}

// Periodically prune expired entries so the Map doesn't grow unbounded.
// Runs once per minute, OR immediately whenever the key cap is exceeded.
let lastSweep = Date.now();
function maybeSweep() {
  const now = Date.now();
  if (buckets.size > MAX_BUCKETS) {
    evictExpiredAndOverflow(now);
    lastSweep = now;
    return;
  }
  if (now - lastSweep < 60_000) return;
  lastSweep = now;
  for (const [k, b] of buckets) {
    if (b.resetAt <= now) buckets.delete(k);
  }
}

export interface RateLimitOptions {
  limit: number;
  windowMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: number;
  retryAfterSec: number;
}

function toResult(count: number, resetAt: number, opts: RateLimitOptions): RateLimitResult {
  const allowed = count <= opts.limit;
  return {
    allowed,
    remaining: Math.max(0, opts.limit - count),
    resetAt,
    retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil((resetAt - Date.now()) / 1000)),
  };
}

// In-memory backend (synchronous). Exported for tests and as the fallback.
export function checkRateLimit(
  key: string,
  opts: RateLimitOptions,
): RateLimitResult {
  maybeSweep();
  const now = Date.now();
  const existing = buckets.get(key);

  if (!existing || existing.resetAt <= now) {
    const resetAt = now + opts.windowMs;
    buckets.set(key, { count: 1, resetAt });
    return toResult(1, resetAt, opts);
  }

  existing.count += 1;
  return toResult(existing.count, existing.resetAt, opts);
}

// ── Shared backend (Upstash Redis REST) ──────────────────────────────────

const UPSTASH_TIMEOUT_MS = 800;
let warnedFallback = false;

function upstashConfig(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/+$/, ""), token } : null;
}

async function upstashRateLimit(
  cfg: { url: string; token: string },
  key: string,
  opts: RateLimitOptions,
): Promise<RateLimitResult> {
  // Window index in the key → each window is its own counter; the TTL just
  // garbage-collects it. INCR + PEXPIRE in one pipeline round-trip.
  const window = Math.floor(Date.now() / opts.windowMs);
  const redisKey = `rl:${key}:${window}`;
  const res = await fetch(`${cfg.url}/pipeline`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify([
      ["INCR", redisKey],
      ["PEXPIRE", redisKey, String(opts.windowMs + 1_000)],
    ]),
    signal: AbortSignal.timeout(UPSTASH_TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Upstash HTTP ${res.status}`);
  const data = (await res.json()) as Array<{ result?: unknown; error?: string }>;
  const count = Number(data?.[0]?.result);
  if (!Number.isFinite(count)) throw new Error("Upstash: bad INCR result");
  return toResult(count, (window + 1) * opts.windowMs, opts);
}

export async function rateLimit(
  key: string,
  opts: RateLimitOptions,
): Promise<RateLimitResult> {
  const cfg = upstashConfig();
  if (cfg) {
    try {
      return await upstashRateLimit(cfg, key, opts);
    } catch (err) {
      // Don't take the API down with the limiter — degrade to per-instance.
      console.error("[rateLimit] Upstash unavailable, using in-memory fallback", (err as Error)?.message);
      return checkRateLimit(key, opts);
    }
  }
  if (process.env.NODE_ENV === "production" && !warnedFallback) {
    warnedFallback = true;
    console.warn(
      "[rateLimit] UPSTASH_REDIS_REST_URL/TOKEN not set — rate limits are per-instance only and ineffective on serverless.",
    );
  }
  return checkRateLimit(key, opts);
}
