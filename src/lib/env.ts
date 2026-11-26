// lib/env.ts
//
// Single source of truth for the server's environment variables.
//
// Every `process.env.*` read in src/ is declared here with its format, so a
// misconfigured deploy fails at boot with ONE clear message ("MONGODB_URI is
// missing, NEXTAUTH_SECRET must be ≥32 chars") instead of surfacing later as
// a cryptic 500 on the first request that happens to touch the variable.
//
// validateEnv() runs from instrumentation register() (Node.js runtime) when
// the server starts. In production it throws; in development it only logs,
// so you can still browse the marketing pages without a database.
//
// It is deliberately NOT run during `next build` (NEXT_PHASE ===
// "phase-production-build"): CI and Vercel build steps often don't have
// runtime secrets, and the build itself never touches them.
//
// Never log values from here — only variable NAMES appear in messages.
// .env.example documents every key below.

import { z } from "zod";

const optionalString = z.string().trim().min(1).optional();
const optionalUrl = z.string().trim().url().optional();

const base64UrlKey = (label: string) =>
  z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_-]+$/, `${label} must be base64url (no padding)`)
    .optional();

const serverSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),

  // ── Required everywhere ────────────────────────────────────────────────
  MONGODB_URI: z
    .string()
    .trim()
    .regex(/^mongodb(\+srv)?:\/\//, "MONGODB_URI must start with mongodb:// or mongodb+srv://"),
  // Signs NextAuth session JWTs (and, by fallback, mobile JWTs + the
  // account-number HMAC). Short secrets are brute-forceable offline.
  NEXTAUTH_SECRET: z
    .string()
    .min(32, "NEXTAUTH_SECRET must be at least 32 characters (openssl rand -base64 32)"),
  GOOGLE_CLIENT_ID: z.string().trim().min(1),
  GOOGLE_CLIENT_SECRET: z.string().trim().min(1),

  // ── Required in production (checked separately below) ─────────────────
  NEXTAUTH_URL: optionalUrl,
  CRON_SECRET: z
    .string()
    .min(16, "CRON_SECRET must be at least 16 characters")
    .optional(),

  // ── Optional ───────────────────────────────────────────────────────────
  // Rotates mobile bearer tokens independently of web sessions (falls back
  // to NEXTAUTH_SECRET).
  MOBILE_JWT_SECRET: z
    .string()
    .min(32, "MOBILE_JWT_SECRET must be at least 32 characters")
    .optional(),
  // Public https origin the mobile OAuth relay should redirect to — only
  // needed when developing through a tunnel (ngrok / devtunnels).
  MOBILE_AUTH_BASE_URL: optionalUrl,
  // Keys the account-number HMAC (lib/crypto.ts). Falls back to
  // NEXTAUTH_SECRET; set it in prod so rotating auth secrets doesn't break
  // statement auto-matching.
  ACCOUNT_NUMBER_HMAC_KEY: z
    .string()
    .min(32, "ACCOUNT_NUMBER_HMAC_KEY must be at least 32 characters")
    .optional(),
  // AES-256-GCM key for optional reversible account-number storage:
  // exactly 32 bytes as 64 hex chars (openssl rand -hex 32).
  ACCOUNT_NUMBER_ENC_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, "ACCOUNT_NUMBER_ENC_KEY must be 64 hex characters (32 bytes)")
    .optional(),

  // Web push (VAPID). Both halves or neither — see the cross-check below.
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: base64UrlKey("NEXT_PUBLIC_VAPID_PUBLIC_KEY"),
  VAPID_PRIVATE_KEY: base64UrlKey("VAPID_PRIVATE_KEY"),
  VAPID_SUBJECT: z
    .string()
    .trim()
    .regex(/^(mailto:|https:\/\/)/, "VAPID_SUBJECT must be a mailto: or https:// URL")
    .optional(),

  // Distributed rate limiting (lib/rateLimit.ts). Without it the limiter is
  // per-instance in-memory only.
  UPSTASH_REDIS_REST_URL: optionalUrl,
  UPSTASH_REDIS_REST_TOKEN: optionalString,

  // Error monitoring. Unset → Sentry is a complete no-op.
  SENTRY_DSN: optionalUrl,
  NEXT_PUBLIC_SENTRY_DSN: optionalUrl,
  // Build-time only (source-map upload).
  SENTRY_AUTH_TOKEN: optionalString,
  SENTRY_ORG: optionalString,
  SENTRY_PROJECT: optionalString,

  // Expo push service. Only needed if "Enhanced push security" is enabled
  // on the Expo project; pushes work without it otherwise.
  EXPO_ACCESS_TOKEN: optionalString,

  // Canonical public origin for metadata/sitemap/robots.
  NEXT_PUBLIC_SITE_URL: optionalUrl,
});

export type ServerEnv = z.infer<typeof serverSchema>;

// Vercel sets NODE_ENV=production for preview deployments too. Treat only the
// real production deployment as "production" for the stricter checks, so a
// preview without CRON_SECRET still boots (with a warning).
export function isProductionDeployment(): boolean {
  if (process.env.VERCEL_ENV) return process.env.VERCEL_ENV === "production";
  return process.env.NODE_ENV === "production";
}

// Empty strings in .env files ("FOO=") mean "unset", not "invalid".
function readRawEnv(): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const key of Object.keys(serverSchema.shape)) {
    const v = process.env[key];
    out[key] = v === undefined || v.trim() === "" ? undefined : v;
  }
  return out;
}

export interface EnvReport {
  ok: boolean;
  errors: string[];
  warnings: string[];
  env?: ServerEnv;
}

export function validateEnv(): EnvReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const raw = readRawEnv();

  const parsed = serverSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = issue.path.join(".") || "(root)";
      // zod's "expected string, received undefined" → friendlier wording.
      const msg =
        issue.code === "invalid_type" && raw[key] === undefined
          ? "is required but not set"
          : issue.message;
      errors.push(`${key}: ${msg}`);
    }
  }

  const env = parsed.success ? parsed.data : undefined;

  const prodOnly = ["NEXTAUTH_URL", "CRON_SECRET"] as const;
  for (const key of prodOnly) {
    if (raw[key]) continue;
    const msg = `${key}: is required in production but not set`;
    if (isProductionDeployment()) errors.push(msg);
    else if (process.env.NODE_ENV === "production") warnings.push(msg);
  }

  // Half-configured web push silently disables sending; flag it.
  if (Boolean(raw.NEXT_PUBLIC_VAPID_PUBLIC_KEY) !== Boolean(raw.VAPID_PRIVATE_KEY)) {
    warnings.push(
      "NEXT_PUBLIC_VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be set together — web push is disabled",
    );
  }
  if (Boolean(raw.UPSTASH_REDIS_REST_URL) !== Boolean(raw.UPSTASH_REDIS_REST_TOKEN)) {
    warnings.push(
      "UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must be set together — falling back to in-memory rate limiting",
    );
  }
  if (isProductionDeployment() && !raw.UPSTASH_REDIS_REST_URL) {
    warnings.push(
      "UPSTASH_REDIS_REST_URL is not set — rate limits are per-instance only",
    );
  }

  return { ok: errors.length === 0, errors, warnings, env };
}

let cached: ServerEnv | null = null;

// Typed accessor for server code. Throws (names only) if the env is invalid.
export function serverEnv(): ServerEnv {
  if (cached) return cached;
  const report = validateEnv();
  if (!report.ok || !report.env) {
    throw new Error(formatEnvErrors(report.errors));
  }
  cached = report.env;
  return cached;
}

export function formatEnvErrors(errors: string[]): string {
  return [
    "Invalid server environment configuration:",
    ...errors.map((e) => `  • ${e}`),
    "See .env.example for every supported variable.",
  ].join("\n");
}

// Called once from instrumentation register() on the Node.js runtime.
export function assertEnvAtBoot(): void {
  // `next build` evaluates server modules but doesn't need runtime secrets.
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  const report = validateEnv();
  for (const w of report.warnings) console.warn(`[env] ${w}`);
  if (report.ok) return;

  const message = formatEnvErrors(report.errors);
  if (process.env.NODE_ENV === "production") {
    // Fail fast: a server that can't reach its DB or sign sessions should
    // not come up and serve 500s.
    throw new Error(message);
  }
  console.error(`[env] ${message}`);
}
