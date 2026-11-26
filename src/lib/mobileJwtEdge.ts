// lib/mobileJwtEdge.ts
//
// Web Crypto verifier for the mobile bearer JWT, used by src/proxy.ts so the
// proxy can (a) reject forged/expired bearer tokens before they reach a route
// and (b) key the rate limit by user instead of by IP. Signature + expiry +
// typ only — revocation (MobileSession lookup) is enforced by getUserId() in
// the route itself.
//
// Key derivation must stay byte-identical to purposeKey() in lib/mobileAuth.ts.

import { MOBILE_ACCESS_PURPOSE, mobileBaseSecret } from "@/lib/mobileJwtShared";

const enc = new TextEncoder();
let cached: { secret: string; key: Promise<CryptoKey> } | null = null;

async function deriveAccessKey(secret: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const derived = await crypto.subtle.sign("HMAC", base, enc.encode(MOBILE_ACCESS_PURPOSE));
  return crypto.subtle.importKey(
    "raw",
    derived,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
}

function accessKey(): Promise<CryptoKey> {
  const secret = mobileBaseSecret();
  if (!cached || cached.secret !== secret) {
    cached = { secret, key: deriveAccessKey(secret) };
  }
  return cached.key;
}

function b64urlToBytes(input: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(input)) return null;
  const pad = input.length % 4 === 0 ? "" : "=".repeat(4 - (input.length % 4));
  try {
    const bin = atob((input + pad).replace(/-/g, "+").replace(/_/g, "/"));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

// Returns the token's user id (`sub`) when the signature, expiry and type
// check out; null otherwise.
export async function verifyMobileAccessTokenEdge(token: string): Promise<string | null> {
  if (token.length > 4096) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, b, s] = parts;
  const sig = b64urlToBytes(s);
  const body = b64urlToBytes(b);
  if (!sig || !body) return null;
  try {
    // subtle.verify compares in constant time.
    const ok = await crypto.subtle.verify("HMAC", await accessKey(), sig, enc.encode(`${h}.${b}`));
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(body));
    if (payload?.typ !== "access") return null;
    if (typeof payload.exp !== "number" || payload.exp * 1000 < Date.now()) return null;
    if (typeof payload.sub !== "string" || !/^[a-f0-9]{24}$/i.test(payload.sub)) return null;
    return payload.sub;
  } catch {
    return null;
  }
}
