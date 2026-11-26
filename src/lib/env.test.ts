import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertEnvAtBoot, validateEnv } from "./env";

// Writable view: Next types NODE_ENV as a readonly literal union.
const env = process.env as Record<string, string | undefined>;

const VALID = {
  MONGODB_URI: "mongodb://localhost:27017/test?replicaSet=rs0",
  NEXTAUTH_SECRET: "x".repeat(32),
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret",
};

// Only the keys env.ts reads; restored after each test.
const KEYS = [
  ...Object.keys(VALID),
  "NODE_ENV",
  "VERCEL_ENV",
  "NEXT_PHASE",
  "NEXTAUTH_URL",
  "CRON_SECRET",
  "ACCOUNT_NUMBER_ENC_KEY",
  "NEXT_PUBLIC_VAPID_PUBLIC_KEY",
  "VAPID_PRIVATE_KEY",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
];

let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, env[k]]));
  for (const k of KEYS) delete env[k];
  Object.assign(env, VALID, { NODE_ENV: "development" });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete env[k];
    else env[k] = saved[k];
  }
  vi.restoreAllMocks();
});

describe("validateEnv", () => {
  it("passes with the required variables in development", () => {
    expect(validateEnv().ok).toBe(true);
  });

  it("reports missing and too-short secrets by name, never by value", () => {
    delete env.MONGODB_URI;
    env.NEXTAUTH_SECRET = "short-secret-value";
    const report = validateEnv();
    expect(report.ok).toBe(false);
    expect(report.errors.join("\n")).toMatch(/MONGODB_URI: is required/);
    expect(report.errors.join("\n")).toMatch(/NEXTAUTH_SECRET/);
    expect(report.errors.join("\n")).not.toContain("short-secret-value");
  });

  it("treats empty strings as unset", () => {
    env.ACCOUNT_NUMBER_ENC_KEY = "";
    expect(validateEnv().ok).toBe(true);
  });

  it("validates the account-number encryption key format", () => {
    env.ACCOUNT_NUMBER_ENC_KEY = "abc";
    expect(validateEnv().ok).toBe(false);
    env.ACCOUNT_NUMBER_ENC_KEY = "a".repeat(64);
    expect(validateEnv().ok).toBe(true);
  });

  it("requires NEXTAUTH_URL and CRON_SECRET in production", () => {
    env.NODE_ENV = "production";
    const report = validateEnv();
    expect(report.ok).toBe(false);
    expect(report.errors.some((e) => e.startsWith("NEXTAUTH_URL"))).toBe(true);
    expect(report.errors.some((e) => e.startsWith("CRON_SECRET"))).toBe(true);
  });

  it("only warns about production-only keys on Vercel previews", () => {
    env.NODE_ENV = "production";
    env.VERCEL_ENV = "preview";
    const report = validateEnv();
    expect(report.ok).toBe(true);
    expect(report.warnings.some((w) => w.startsWith("CRON_SECRET"))).toBe(true);
  });

  it("warns when only half of the VAPID pair is set", () => {
    env.VAPID_PRIVATE_KEY = "abc_DEF-123";
    expect(validateEnv().warnings.join()).toMatch(/VAPID/);
  });
});

describe("assertEnvAtBoot", () => {
  it("throws in production when invalid", () => {
    env.NODE_ENV = "production";
    delete env.GOOGLE_CLIENT_ID;
    expect(() => assertEnvAtBoot()).toThrow(/GOOGLE_CLIENT_ID/);
  });

  it("only logs in development", () => {
    delete env.GOOGLE_CLIENT_ID;
    expect(() => assertEnvAtBoot()).not.toThrow();
    expect(console.error).toHaveBeenCalled();
  });

  it("is skipped during next build", () => {
    env.NODE_ENV = "production";
    env.NEXT_PHASE = "phase-production-build";
    delete env.MONGODB_URI;
    expect(() => assertEnvAtBoot()).not.toThrow();
  });
});
