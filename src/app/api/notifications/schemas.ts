// app/api/notifications/schemas.ts
//
// Input validation for every notification route. Colocated here (not a
// route file — Next only routes `route.ts`).
//
// ── Why the web-push endpoint is allow-listed ─────────────────────────────
// web-push POSTs an encrypted payload to whatever `endpoint` a subscription
// names. Without validation, any signed-in user could register
// `https://10.0.0.5:8443/admin` (or a cloud metadata address) and make our
// server issue requests into its own network on every notification — a
// server-side request forgery primitive. Real browsers only ever hand out
// endpoints on a handful of push-service hosts, so we accept exactly those,
// over https on the default port, with no credentials in the URL.
import { z } from "zod";

// Exact hosts, plus suffixes that must match on a label boundary
// (".push.apple.com" accepts "api.push.apple.com", not "evilpush.apple.com").
const PUSH_HOSTS = new Set([
  "fcm.googleapis.com", // Chrome, Edge (Chromium), Opera, Samsung Internet
  "updates.push.services.mozilla.com", // Firefox
  "web.push.apple.com", // Safari / iOS PWAs
]);
const PUSH_HOST_SUFFIXES = [
  ".push.services.mozilla.com",
  ".notify.windows.com", // legacy Edge / WNS
  ".push.apple.com",
];

export function isAllowedPushEndpoint(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  // Non-default ports are never used by push services and are a classic
  // way to reach internal admin panels.
  if (url.port !== "") return false;
  const host = url.hostname.toLowerCase();
  if (PUSH_HOSTS.has(host)) return true;
  return PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s) && host.length > s.length);
}

// Browsers serialise PushSubscription keys as unpadded base64url. Accept
// stray padding, then insist on the exact decoded size the Web Push
// encryption scheme (RFC 8291) requires.
function base64UrlKey(bytes: number, label: string, check?: (b: Buffer) => boolean) {
  return z
    .string()
    .max(128)
    .regex(/^[A-Za-z0-9_-]+={0,2}$/, `${label} must be base64url`)
    .transform((s) => s.replace(/=+$/, ""))
    .refine((s) => {
      const buf = Buffer.from(s, "base64url");
      return buf.length === bytes && (!check || check(buf));
    }, `${label} must decode to ${bytes} bytes`);
}

const endpointSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine(isAllowedPushEndpoint, "Unsupported push service endpoint");

export const webPushSubscriptionSchema = z.object({
  endpoint: endpointSchema,
  expirationTime: z.number().nullable().optional(),
  keys: z.object({
    // Uncompressed P-256 public key: 0x04 || X(32) || Y(32).
    p256dh: base64UrlKey(65, "keys.p256dh", (b) => b[0] === 0x04),
    auth: base64UrlKey(16, "keys.auth"),
  }),
});

export const subscribeBodySchema = z.object({
  subscription: webPushSubscriptionSchema,
});

// Unsubscribing only needs to identify the row; no host check so a user can
// always remove a stale row even if the allow-list changes later.
export const unsubscribeBodySchema = z.object({
  endpoint: z.string().trim().min(1).max(2048),
});

// Test-notification payload. `url` ends up in the service worker's
// notificationclick → clients.openWindow(url), so it must be a same-origin
// path — an absolute URL would turn our push into an open redirect.
export const sendBodySchema = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(500),
  url: z
    .string()
    .trim()
    .max(300)
    .regex(/^\/(?!\/)[^\s\\]*$/, "url must be a same-origin path")
    .optional(),
});

// ── Expo push tokens (mobile app) ─────────────────────────────────────────
// `ExponentPushToken[...]` (classic) or `ExpoPushToken[...]`. The inner part
// is opaque; we only bound it and forbid whitespace/brackets. The token is
// never used to pick a host — we always POST to exp.host — so there is no
// SSRF surface here, just storage hygiene.
export const EXPO_PUSH_TOKEN_RE = /^Expo(?:nent)?PushToken\[[^\s[\]]{1,180}\]$/;

const expoTokenSchema = z
  .string()
  .trim()
  .max(200)
  .regex(EXPO_PUSH_TOKEN_RE, "Invalid Expo push token");

export const mobileTokenRegisterSchema = z.object({
  token: expoTokenSchema,
  platform: z.enum(["android", "ios"]),
  prefs: z
    .object({
      budgetAlerts: z.boolean(),
      investUpdates: z.boolean(),
    })
    .optional(),
});

export const mobileTokenDeleteSchema = z.object({
  token: expoTokenSchema,
});

// Shared 400 body. Field-level messages only — never echo the input back.
export function validationError(error: z.ZodError) {
  return Response.json(
    {
      message: "Validation failed",
      type: "error",
      success: false,
      errors: z.flattenError(error).fieldErrors,
    },
    { status: 400 },
  );
}

// Malformed JSON → 400 (not 500). Returns undefined on parse failure.
export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return undefined;
  }
}
