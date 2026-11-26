// instrumentation.ts
//
// Next.js calls register() once per server instance before it handles any
// request (Node.js and Edge runtimes separately). Two jobs:
//
//   1. Validate the environment on the Node.js runtime so a misconfigured
//      production deploy fails fast with a readable list of missing/invalid
//      variables (see lib/env.ts). Skipped during `next build`.
//   2. Initialise Sentry for the active runtime (no-op without SENTRY_DSN).
//
// onRequestError forwards errors thrown in route handlers, server components
// and the proxy to Sentry; it's harmless when Sentry isn't initialised.
import * as Sentry from "@sentry/nextjs";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { assertEnvAtBoot } = await import("./lib/env");
    assertEnvAtBoot();
    await import("./sentry.server.config");
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}

export const onRequestError = Sentry.captureRequestError;
