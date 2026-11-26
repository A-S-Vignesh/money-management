// lib/mobileAuth.ts
//
// Mobile auth path: signed HS256 bearer JWT used by the React Native app for
// `Authorization: Bearer` headers, backed by a server-side MobileSession row
// so every token is revocable (logout, account deletion).
//
// Sign-in uses an OAuth relay with PKCE (see /api/auth/mobile/*):
//   start    → app sends a PKCE code_challenge; we sign it into the state
//   callback → Google verified; we store a single-use code bound to that
//              challenge and deep-link ONLY the code back to the app
//   exchange → app redeems code + code_verifier over HTTPS for the JWT
// A bearer token never travels through the custom-scheme deep link, so an
// app that hijacks `moneynest://` holds a code it cannot redeem.
//
// Web (browser) auth is unchanged — NextAuth session cookies still work
// for everything that uses `getServerSession(authOptions)`.

import crypto from "node:crypto";
import mongoose from "mongoose";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/authOptions";
import User from "@/models/User";
import MobileSession from "@/models/MobileSession";
import MobileAuthCode from "@/models/MobileAuthCode";
import { connectToDatabase } from "@/lib/mongodb";
import {
  MOBILE_ACCESS_PURPOSE,
  MOBILE_STATE_PURPOSE,
  mobileBaseSecret,
} from "@/lib/mobileJwtShared";

const ALG = "HS256";
export const JWT_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days (revocable via MobileSession)
const AUTH_CODE_TTL_SECONDS = 120;
// Refresh MobileSession.lastUsedAt at most this often — avoids a DB write on
// every API call while still showing roughly when a device was last active.
const SESSION_TOUCH_INTERVAL_MS = 60 * 60 * 1000;

function b64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=+$/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function b64urlDecode(input: string): Buffer {
  const pad = input.length % 4 === 0 ? "" : "=".repeat(4 - (input.length % 4));
  const b64 = (input + pad).replace(/-/g, "+").replace(/_/g, "/");
  return Buffer.from(b64, "base64");
}

function sha256b64url(input: string): string {
  return b64url(crypto.createHash("sha256").update(input, "ascii").digest());
}

// Resolve the backend's PUBLIC base URL for building OAuth redirect URIs.
//
// `new URL(req.url).origin` is the host the SERVER sees. Behind a tunnel/proxy
// (VS Code dev tunnels, ngrok, etc.) that's the localhost target the tunnel
// forwards to — NOT the public https host Google must redirect the phone back
// to. So prefer an explicit override, then standard forwarded headers, then
// fall back to the request origin (correct for direct localhost and Vercel).
//
// Set MOBILE_AUTH_BASE_URL in the backend .env when developing through a tunnel,
// e.g. MOBILE_AUTH_BASE_URL=https://cn7cwwkv-3000.inc1.devtunnels.ms
export function publicBaseUrl(req: Request): string {
  const explicit = process.env.MOBILE_AUTH_BASE_URL;
  if (explicit) return explicit.replace(/\/+$/, "");

  const fwdHost = req.headers.get("x-forwarded-host");
  if (fwdHost) {
    const proto = req.headers.get("x-forwarded-proto") || "https";
    return `${proto}://${fwdHost}`;
  }

  return new URL(req.url).origin;
}

// Purpose-bound signing keys. The access token and the OAuth state token are
// both HS256 envelopes; deriving a distinct key per purpose (plus the `typ`
// claim) means one can never be replayed as the other, and neither shares a
// key with NextAuth's own cookie JWT even when they share a base secret.
// Derivation must stay byte-identical to lib/mobileJwtEdge.ts (proxy).
function purposeKey(purpose: string): Buffer {
  return crypto.createHmac("sha256", mobileBaseSecret()).update(purpose).digest();
}

function sign(purpose: string, input: string): string {
  return b64url(crypto.createHmac("sha256", purposeKey(purpose)).update(input).digest());
}

// Constant-time string compare to defuse timing attacks on the signature.
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function encode(purpose: string, payload: object): string {
  const header = b64url(JSON.stringify({ alg: ALG, typ: "JWT" }));
  const body = b64url(JSON.stringify(payload));
  return `${header}.${body}.${sign(purpose, `${header}.${body}`)}`;
}

function decode(purpose: string, token: string): Record<string, unknown> | null {
  if (typeof token !== "string" || token.length > 4096) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, b, s] = parts;
  if (!safeEqual(s, sign(purpose, `${h}.${b}`))) return null;
  try {
    const header = JSON.parse(b64urlDecode(h).toString("utf-8"));
    if (header?.alg !== ALG) return null;
    const payload = JSON.parse(b64urlDecode(b).toString("utf-8"));
    if (typeof payload !== "object" || payload === null) return null;
    if (typeof payload.exp !== "number" || payload.exp * 1000 < Date.now()) return null;
    return payload as Record<string, unknown>;
  } catch {
    return null;
  }
}

// ── Return-URL allow-list ────────────────────────────────────────────────
// The callback deep-links the one-time code to `returnTo`, and the bounce
// page embeds it in HTML — so it must be an EXACT known app URL, never a
// prefix match (a prefix check let `moneynest://x</script><script>…` through
// and turned the bounce page into reflected XSS).

// Accepted by every environment: the standalone/production deep link that
// `Linking.createURL("auth")` yields with the `moneynest` scheme.
const RETURN_URLS = new Set(["moneynest://auth", "moneynest:///auth"]);
// Development-only extras: Expo Dev Client scheme.
const DEV_RETURN_URLS = new Set(["exp+money-nest://auth", "exp+money-nest:///auth"]);
// Expo Go: exp://<host>[:port]/--/auth — dev servers only, and only for
// loopback / private-LAN / Expo-tunnel hosts.
const EXPO_GO_RE = /^exp:\/\/([a-z0-9.-]{1,253})(?::(\d{1,5}))?\/--\/auth$/i;
const DEV_EXP_HOSTS = new Set(["localhost", "u.expo.dev"]);

function isPrivateIPv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const o = m.slice(1).map(Number);
  if (o.some((n) => n > 255)) return false;
  return (
    o[0] === 10 ||
    o[0] === 127 ||
    (o[0] === 192 && o[1] === 168) ||
    (o[0] === 172 && o[1] >= 16 && o[1] <= 31)
  );
}

export function isAllowedReturnUrl(url: string): boolean {
  if (typeof url !== "string" || url.length > 200) return false;
  if (RETURN_URLS.has(url)) return true;
  if (process.env.NODE_ENV === "production") return false;
  if (DEV_RETURN_URLS.has(url)) return true;

  const m = EXPO_GO_RE.exec(url);
  if (!m) return false;
  const host = m[1].toLowerCase();
  return (
    DEV_EXP_HOSTS.has(host) ||
    isPrivateIPv4(host) ||
    /^(?:[a-z0-9-]+\.)+exp\.direct$/.test(host)
  );
}

// ── PKCE (RFC 7636, S256 only) ───────────────────────────────────────────

const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
const AUTH_CODE_RE = /^[A-Za-z0-9_-]{43}$/;

export function isValidCodeChallenge(value: unknown): value is string {
  return typeof value === "string" && PKCE_CHALLENGE_RE.test(value);
}

export function isValidCodeVerifier(value: unknown): value is string {
  return typeof value === "string" && PKCE_VERIFIER_RE.test(value);
}

export function pkceChallengeFor(verifier: string): string {
  return sha256b64url(verifier);
}

// ── OAuth state token ────────────────────────────────────────────────────
// Short-lived signed envelope that carries the app's `returnTo` deep link and
// PKCE challenge through Google's OAuth round-trip. No PII.

const STATE_TTL_SECONDS = 60 * 10; // 10 minutes

export interface MobileStatePayload {
  typ: "state";
  returnTo: string;
  codeChallenge: string;
  iat: number;
  exp: number;
}

export function signMobileState(input: {
  returnTo: string;
  codeChallenge: string;
}): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: MobileStatePayload = {
    typ: "state",
    returnTo: input.returnTo,
    codeChallenge: input.codeChallenge,
    iat: now,
    exp: now + STATE_TTL_SECONDS,
  };
  return encode(MOBILE_STATE_PURPOSE, payload);
}

export function verifyMobileState(token: string): MobileStatePayload | null {
  const p = decode(MOBILE_STATE_PURPOSE, token);
  if (!p || p.typ !== "state") return null;
  if (typeof p.returnTo !== "string" || !isAllowedReturnUrl(p.returnTo)) return null;
  if (!isValidCodeChallenge(p.codeChallenge)) return null;
  return p as unknown as MobileStatePayload;
}

// ── Access token (bearer JWT) ────────────────────────────────────────────

export interface MobileJwtPayload {
  typ: "access";
  sub: string; // userId (Mongo ObjectId as string)
  email: string;
  sid: string; // MobileSession._id — revocation handle
  iat: number;
  exp: number;
}

export function signMobileJwt(payload: {
  sub: string;
  email: string;
  sid: string;
}): string {
  const now = Math.floor(Date.now() / 1000);
  const full: MobileJwtPayload = {
    typ: "access",
    sub: payload.sub,
    email: payload.email,
    sid: payload.sid,
    iat: now,
    exp: now + JWT_TTL_SECONDS,
  };
  return encode(MOBILE_ACCESS_PURPOSE, full);
}

// Signature + expiry + shape only. Callers that authorize requests must use
// getUserId(), which also checks the session hasn't been revoked.
export function verifyMobileJwt(token: string): MobileJwtPayload | null {
  const p = decode(MOBILE_ACCESS_PURPOSE, token);
  if (!p || p.typ !== "access") return null;
  if (typeof p.sub !== "string" || !mongoose.isValidObjectId(p.sub)) return null;
  if (typeof p.email !== "string" || typeof p.sid !== "string") return null;
  return p as unknown as MobileJwtPayload;
}

// Mint a revocable mobile session: one MobileSession row + a JWT naming it.
export async function createMobileSession(
  user: { _id: { toString(): string }; email: string },
  userAgent?: string | null,
): Promise<string> {
  await connectToDatabase();
  const sid = b64url(crypto.randomBytes(16));
  const now = Date.now();
  await MobileSession.create({
    _id: sid,
    userId: user._id,
    expiresAt: new Date(now + JWT_TTL_SECONDS * 1000),
    lastUsedAt: new Date(now),
    userAgent: userAgent ? userAgent.slice(0, 300) : undefined,
  });
  return signMobileJwt({ sub: user._id.toString(), email: user.email, sid });
}

export async function revokeMobileSession(payload: MobileJwtPayload): Promise<void> {
  await connectToDatabase();
  await MobileSession.deleteOne({ _id: payload.sid, userId: payload.sub });
}

// ── Single-use authorization codes (PKCE-bound) ──────────────────────────

export async function issueMobileAuthCode(
  userId: string,
  codeChallenge: string,
): Promise<string> {
  await connectToDatabase();
  const code = b64url(crypto.randomBytes(32));
  await MobileAuthCode.create({
    codeHash: sha256b64url(code),
    codeChallenge,
    userId,
    expiresAt: new Date(Date.now() + AUTH_CODE_TTL_SECONDS * 1000),
  });
  return code;
}

// Returns the userId the code was issued to, or null. The row is deleted
// atomically BEFORE the verifier is checked, so each code gets exactly one
// redemption attempt — a wrong verifier burns it (no brute forcing).
export async function redeemMobileAuthCode(
  code: unknown,
  verifier: unknown,
): Promise<string | null> {
  if (typeof code !== "string" || !AUTH_CODE_RE.test(code)) return null;
  if (!isValidCodeVerifier(verifier)) return null;
  await connectToDatabase();
  const row = await MobileAuthCode.findOneAndDelete({
    codeHash: sha256b64url(code),
    expiresAt: { $gt: new Date() },
  }).lean();
  if (!row) return null;
  if (!safeEqual(pkceChallengeFor(verifier), row.codeChallenge)) return null;
  return row.userId.toString();
}

// ── Google ID token verification ─────────────────────────────────────────
// Uses Google's tokeninfo endpoint. Avoids a heavyweight google-auth-library
// dep at the cost of one extra HTTPS round-trip per sign-in (acceptable —
// sign-in happens rarely).

interface GoogleTokenInfo {
  // selected fields — the endpoint returns more
  iss: string;
  sub: string;
  email: string;
  email_verified: string | boolean;
  name?: string;
  picture?: string;
  aud: string;
  exp: string | number;
  error_description?: string;
}

// Google issues id_tokens from exactly these issuers. Verifying `iss` ensures
// the token came from Google and not another IdP that happens to round-trip
// through the tokeninfo endpoint.
const GOOGLE_ISSUERS = new Set([
  "accounts.google.com",
  "https://accounts.google.com",
]);

export async function verifyGoogleIdToken(idToken: string): Promise<{
  sub: string;
  email: string;
  name?: string;
  picture?: string;
} | null> {
  const expectedAud = process.env.GOOGLE_CLIENT_ID;
  if (!expectedAud) {
    throw new Error("GOOGLE_CLIENT_ID is not set.");
  }

  const res = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
    { signal: AbortSignal.timeout(8000) },
  );
  if (!res.ok) return null;
  const info = (await res.json()) as GoogleTokenInfo;
  if (info.error_description) return null;
  if (!GOOGLE_ISSUERS.has(info.iss)) return null;
  if (info.aud !== expectedAud) return null;
  const verified =
    info.email_verified === true || info.email_verified === "true";
  if (!verified) return null;
  if (typeof info.exp !== "undefined") {
    const exp = typeof info.exp === "string" ? parseInt(info.exp, 10) : info.exp;
    if (exp * 1000 < Date.now()) return null;
  }
  return {
    sub: info.sub,
    email: info.email,
    name: info.name,
    picture: info.picture,
  };
}

// ── Unified user-id resolver ─────────────────────────────────────────────
// Routes that need to support BOTH web (NextAuth session cookies) AND
// mobile (Bearer JWT) call this instead of `getServerSession(authOptions)`.
//
// DB errors propagate (→ 500) rather than resolving to null: a 401 makes the
// mobile app sign the user out, which a transient DB blip must not do.

export async function getUserId(req: Request): Promise<string | null> {
  const authHeader = req.headers.get("authorization");
  if (authHeader !== null) {
    // An Authorization header means a bearer client. Never fall back to the
    // cookie when the bearer is bad — the proxy exempts bearer requests from
    // the CSRF Origin check, so a cookie fallback here would let a junk
    // `Authorization` header smuggle a cookie-authenticated cross-site write.
    if (!authHeader.startsWith("Bearer ")) return null;
    const payload = verifyMobileJwt(authHeader.slice("Bearer ".length).trim());
    if (!payload) return null;

    await connectToDatabase();
    const session = await MobileSession.findOne(
      { _id: payload.sid, userId: payload.sub },
      { lastUsedAt: 1, expiresAt: 1 },
    ).lean();
    // Missing row = logged out, revoked, or the account was deleted (account
    // deletion removes every MobileSession for the user).
    if (!session || session.expiresAt.getTime() <= Date.now()) return null;
    if (Date.now() - session.lastUsedAt.getTime() > SESSION_TOUCH_INTERVAL_MS) {
      // Best-effort activity stamp; losing it to a frozen lambda is harmless.
      void MobileSession.updateOne(
        { _id: payload.sid },
        { $set: { lastUsedAt: new Date() } },
      ).catch(() => {});
    }
    return payload.sub;
  }

  const session = await getServerSession(authOptions);
  const id = session?.user?._id as string | undefined;
  if (!id || !mongoose.isValidObjectId(id)) return null;
  // The NextAuth cookie is a stateless 30-day JWT: after account deletion a
  // session on another device would keep "working" and write orphaned data.
  await connectToDatabase();
  const exists = await User.exists({ _id: id });
  return exists ? id : null;
}
