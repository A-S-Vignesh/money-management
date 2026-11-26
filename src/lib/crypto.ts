// lib/crypto.ts
//
// Helpers for handling sensitive identifiers (currently: bank account numbers).
//
// Design — we never store a full account number in plaintext. Instead:
//   • accountNumberLast4 — last 4 digits, safe to display (bank/PCI convention)
//   • accountNumberHash  — keyed HMAC-SHA256, irreversible, deterministic so a
//                          statement can be auto-matched to an account without
//                          ever persisting the number itself.
//   • accountNumberEnc   — OPTIONAL AES-256-GCM ciphertext, only produced when
//                          ACCOUNT_NUMBER_ENC_KEY is set (i.e. you have a
//                          concrete need to recover the full number later).
//
// A keyed HMAC (not a bare SHA-256) is required: the account-number keyspace is
// small enough to brute-force/rainbow-table a plain hash, but not an HMAC whose
// key the attacker doesn't have.
//
// This module uses the Node crypto API, so any route importing it must run on
// the Node.js runtime (the Next.js API-route default) — not the Edge runtime.

import crypto from "crypto";

// Secret used to key the account-number HMAC. Prefers a dedicated key but falls
// back to NEXTAUTH_SECRET so the feature works out of the box; a dedicated
// ACCOUNT_NUMBER_HMAC_KEY is recommended in production so rotating auth secrets
// doesn't silently break account auto-matching.
function hmacKey(): string {
  const k = process.env.ACCOUNT_NUMBER_HMAC_KEY || process.env.NEXTAUTH_SECRET;
  if (!k) {
    throw new Error(
      "ACCOUNT_NUMBER_HMAC_KEY (or NEXTAUTH_SECRET) must be set to hash account numbers",
    );
  }
  return k;
}

// Strip formatting so "0351 0005-0314773" and "035100050314773" hash/compare
// identically. Leading zeros are significant and intentionally kept.
export function normalizeAccountNumber(raw: string): string {
  return raw.replace(/[\s-]/g, "").trim();
}

// Deterministic, irreversible. Two equal account numbers always produce the
// same hash → enables exact-match lookups without storing the number.
export function hashAccountNumber(raw: string): string {
  return crypto
    .createHmac("sha256", hmacKey())
    .update(normalizeAccountNumber(raw))
    .digest("hex");
}

// Last 4 digits — the only part we ever show. Returns "" for short inputs.
export function accountNumberLast4(raw: string): string {
  return normalizeAccountNumber(raw).slice(-4);
}

// ── Optional reversible encryption (off unless ACCOUNT_NUMBER_ENC_KEY set) ──
// Key must be 32 bytes, hex-encoded (64 chars). Output format: iv:tag:ciphertext
// (all hex). AES-256-GCM gives confidentiality + integrity (the auth tag fails
// closed if the ciphertext is tampered).

function encKey(): Buffer | null {
  const hex = process.env.ACCOUNT_NUMBER_ENC_KEY;
  if (!hex) return null;
  const key = Buffer.from(hex, "hex");
  if (key.length !== 32) {
    throw new Error(
      "ACCOUNT_NUMBER_ENC_KEY must be 32 bytes encoded as 64 hex characters",
    );
  }
  return key;
}

// Returns the encrypted payload, or null when no encryption key is configured
// (in which case the caller simply doesn't persist a full number — by design).
export function encryptAccountNumber(raw: string): string | null {
  const key = encKey();
  if (!key) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([
    cipher.update(normalizeAccountNumber(raw), "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${enc.toString("hex")}`;
}

export function decryptAccountNumber(payload: string): string | null {
  const key = encKey();
  if (!key) return null;
  const [ivHex, tagHex, dataHex] = payload.split(":");
  if (!ivHex || !tagHex || !dataHex) {
    throw new Error("Malformed encrypted account-number payload");
  }
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(ivHex, "hex"),
  );
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  const dec = Buffer.concat([
    decipher.update(Buffer.from(dataHex, "hex")),
    decipher.final(),
  ]);
  return dec.toString("utf8");
}

// Convenience: derive all three storable forms from a raw account number in one
// call. `enc` is null unless ACCOUNT_NUMBER_ENC_KEY is configured.
export function deriveAccountNumberFields(raw: string): {
  accountNumberLast4: string;
  accountNumberHash: string;
  accountNumberEnc: string | null;
} {
  return {
    accountNumberLast4: accountNumberLast4(raw),
    accountNumberHash: hashAccountNumber(raw),
    accountNumberEnc: encryptAccountNumber(raw),
  };
}
