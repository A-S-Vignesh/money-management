// lib/mobileJwtShared.ts
//
// Runtime-neutral constants shared by the Node verifier (lib/mobileAuth.ts)
// and the proxy verifier (lib/mobileJwtEdge.ts). No Node-only imports here.

// Key-derivation labels: purposeKey = HMAC-SHA256(baseSecret, label).
export const MOBILE_ACCESS_PURPOSE = "money-nest/mobile-access/v1";
export const MOBILE_STATE_PURPOSE = "money-nest/mobile-state/v1";

// MOBILE_JWT_SECRET lets mobile tokens be rotated independently of web
// sessions; it falls back to NEXTAUTH_SECRET so existing deploys keep working.
export function mobileBaseSecret(): string {
  const s = process.env.MOBILE_JWT_SECRET || process.env.NEXTAUTH_SECRET;
  if (!s) {
    throw new Error(
      "MOBILE_JWT_SECRET / NEXTAUTH_SECRET is not set — mobile JWT signing/verification needs it.",
    );
  }
  return s;
}
