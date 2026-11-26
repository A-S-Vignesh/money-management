// proxy.ts (Next 16 — formerly middleware.ts)
//
// Proxy that runs before /api/* and /dashboard/* requests. Four concerns:
//
//   1. Auth gate: any /dashboard/* request without a valid session is
//      redirected to /login?callbackUrl=<original-path>.
//
//   2. Bearer pre-check: a request carrying `Authorization: Bearer` must
//      carry a validly signed, unexpired mobile token — otherwise 401 here.
//      (Revocation is enforced per-route by getUserId.) Only VERIFIED bearer
//      requests are exempt from the CSRF check below.
//
//   3. CSRF: state-changing cookie requests (POST/PUT/PATCH/DELETE) must
//      come from our own origin. SameSite=Lax cookies (NextAuth default)
//      already block most cross-site form submits; this is belt-and-braces
//      and also blocks malicious fetches from other tabs.
//
//   4. Rate limiting: per user (web cookie or mobile bearer) with separate
//      read/write budgets, per IP for anonymous requests, and a tight per-IP
//      budget on the sign-in endpoints. Shared across instances when Upstash
//      is configured (see lib/rateLimit.ts).
import { NextRequest, NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import { rateLimit } from "@/lib/rateLimit";
import { verifyMobileAccessTokenEdge } from "@/lib/mobileJwtEdge";

// Limits per minute. Generous for normal use, tight enough that a runaway
// client or a single attacker can't melt the DB.
const READ_LIMIT = { limit: 240, windowMs: 60_000 };
const WRITE_LIMIT = { limit: 60, windowMs: 60_000 };
const ANON_LIMIT = { limit: 30, windowMs: 60_000 };
// Sign-in endpoints call Google and write sessions/codes — keep them tight.
const AUTH_LIMIT = { limit: 20, windowMs: 60_000 };

const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function clientIp(req: NextRequest): string {
  // Prefer headers set by the trusted edge/proxy over X-Forwarded-For. A client
  // can send an arbitrary `X-Forwarded-For` and most proxies APPEND rather than
  // replace it, so its left-most value is attacker-controlled — keying the anon
  // rate-limit bucket off it lets an attacker both evade the limit (fresh key
  // per request) and inflate the bucket Map. `x-real-ip` (and Vercel's
  // `x-vercel-forwarded-for`) are set by the platform and not client-spoofable
  // ON VERCEL — behind another host, make sure its proxy overwrites them.
  const real = req.headers.get("x-real-ip");
  if (real) return real.trim();
  const vercel = req.headers.get("x-vercel-forwarded-for");
  if (vercel) return vercel.split(",")[0].trim();
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return "unknown";
}

function isSameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  const referer = req.headers.get("referer");
  const host = req.headers.get("host");
  if (!host) return false;

  // Build the set of acceptable origins. NEXTAUTH_URL is the source of truth
  // in prod; in dev we also accept the request's own host.
  const allowed = new Set<string>();
  const envUrl = process.env.NEXTAUTH_URL;
  if (envUrl) {
    try {
      allowed.add(new URL(envUrl).origin);
    } catch {
      /* ignore malformed env */
    }
  }
  // Accept the request's own host. In production we only trust the HTTPS
  // origin — a downgraded http:// origin should never be honoured — and
  // NEXTAUTH_URL above remains the primary source of truth. The plain-http
  // variant is dev-only (localhost / LAN testing).
  allowed.add(`https://${host}`);
  if (process.env.NODE_ENV !== "production") {
    allowed.add(`http://${host}`);
  }

  if (origin) return allowed.has(origin);
  if (referer) {
    try {
      return allowed.has(new URL(referer).origin);
    } catch {
      return false;
    }
  }
  // No Origin or Referer header on a state-changing request → suspicious.
  return false;
}

function jsonError(status: number, message: string, headers?: Headers): NextResponse {
  const h = headers ?? new Headers();
  h.set("content-type", "application/json");
  h.set("cache-control", "no-store");
  return new NextResponse(
    JSON.stringify({ message, type: "error", success: false }),
    { status, headers: h },
  );
}

async function limitOrNull(
  key: string,
  limits: { limit: number; windowMs: number },
): Promise<{ blocked: NextResponse | null; headers: Headers }> {
  const result = await rateLimit(key, limits);
  const headers = new Headers({
    "X-RateLimit-Limit": String(limits.limit),
    "X-RateLimit-Remaining": String(result.remaining),
    "X-RateLimit-Reset": String(Math.floor(result.resetAt / 1000)),
  });
  if (result.allowed) return { blocked: null, headers };
  headers.set("Retry-After", String(result.retryAfterSec));
  return {
    blocked: jsonError(429, `Too many requests. Try again in ${result.retryAfterSec}s.`, headers),
    headers,
  };
}

// Scheduled jobs authenticate with `Authorization: Bearer ${CRON_SECRET}`
// (Vercel Cron sends exactly that). Only these paths may use it; each route
// re-verifies the secret itself.
const CRON_PATHS = new Set(["/api/cron/notifications", "/api/accounts/recompute-all"]);

// Length-independent constant-time compare (no node:crypto in this file).
function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function isCronCall(pathname: string, authz: string | null): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || !authz || !CRON_PATHS.has(pathname)) return false;
  return constantTimeEqual(authz, `Bearer ${secret}`);
}

function isSignInEndpoint(pathname: string, method: string): boolean {
  // Mobile relay + exchange + native-token sign-in, and NextAuth's own
  // OAuth callback / sign-in POSTs. NOT /api/auth/session — the web client
  // polls it and must never be throttled into a logged-out UI.
  if (pathname.startsWith("/api/auth/mobile/")) return true;
  if (pathname.startsWith("/api/auth/callback/")) return true;
  return pathname.startsWith("/api/auth/signin") && method === "POST";
}

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const method = req.method.toUpperCase();

  // ── Dashboard auth gate ──
  // Any /dashboard/* (or /dashboard) request without a session goes to /login
  // with a callbackUrl so we land them back where they were trying to go.
  if (pathname === "/dashboard" || pathname.startsWith("/dashboard/")) {
    const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
    if (!(token?._id || token?.sub)) {
      const url = req.nextUrl.clone();
      url.pathname = "/login";
      url.searchParams.set("callbackUrl", pathname);
      return NextResponse.redirect(url);
    }
    // Authed dashboard requests pass through — no rate limit on page loads.
    return NextResponse.next();
  }

  // ── API only beyond this point ──

  // Auth routes: NextAuth has its own CSRF handling, and the mobile relay is
  // a top-level browser navigation (no Origin). Only rate-limit sign-in.
  if (pathname.startsWith("/api/auth/")) {
    if (!isSignInEndpoint(pathname, method)) return NextResponse.next();
    const { blocked, headers } = await limitOrNull(`auth:ip:${clientIp(req)}`, AUTH_LIMIT);
    if (blocked) return blocked;
    const res = NextResponse.next();
    headers.forEach((v, k) => res.headers.set(k, v));
    return res;
  }

  // ── Identify the caller ──
  // Bearer (mobile) first: if the header is present it MUST verify. Routes
  // never fall back to the cookie for a bearer request either (getUserId).
  let userId: string | null = null;
  let verifiedBearer = false;
  const authz = req.headers.get("authorization");
  if (isCronCall(pathname, authz)) return NextResponse.next();
  if (authz !== null) {
    const sub = authz.startsWith("Bearer ")
      ? await verifyMobileAccessTokenEdge(authz.slice("Bearer ".length).trim())
      : null;
    if (!sub) return jsonError(401, "Unauthorized");
    userId = sub;
    verifiedBearer = true;
  } else {
    const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
    userId = (token?._id as string | undefined) || token?.sub || null;
  }

  // ── CSRF: Origin/Referer check on state-changing cookie requests ──
  // Verified bearer requests are exempt: browsers NEVER auto-attach an
  // Authorization header, so a malicious page can't forge one, and the
  // mobile app legitimately calls cross-origin (no Origin of ours).
  if (STATE_CHANGING.has(method) && !verifiedBearer && !isSameOrigin(req)) {
    return jsonError(403, "Cross-origin request blocked");
  }

  // ── Rate limit ──
  let key: string;
  let limits: { limit: number; windowMs: number };
  if (userId) {
    const write = STATE_CHANGING.has(method);
    key = `u:${userId}:${write ? "write" : "read"}`;
    limits = write ? WRITE_LIMIT : READ_LIMIT;
  } else {
    key = `ip:${clientIp(req)}`;
    limits = ANON_LIMIT;
  }

  const { blocked, headers } = await limitOrNull(key, limits);
  if (blocked) return blocked;

  const res = NextResponse.next();
  headers.forEach((v, k) => res.headers.set(k, v));
  return res;
}

export const config = {
  // Apply to every API route AND the dashboard tree. Everything else
  // (landing page, login, static assets) skips the proxy.
  matcher: ["/api/:path*", "/dashboard", "/dashboard/:path*"],
};
