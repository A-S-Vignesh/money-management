// instrumentation-client.ts
//
// Browser-side Sentry. Next.js runs this file before the app hydrates.
// No-op when NEXT_PUBLIC_SENTRY_DSN is unset.
//
// Events go to the same-origin `/monitoring` tunnel (configured via
// withSentryConfig's tunnelRoute in next.config.ts), so the CSP's
// `connect-src 'self'` needs no Sentry hosts and ad-blockers don't drop
// reports.
//
// Deliberately NOT enabled: Session Replay (it would record balances and
// transaction lists on screen) and performance tracing (URLs carry financial
// filters). Errors only.
import * as Sentry from "@sentry/nextjs";
import { scrubEvent, sharedSentryOptions } from "./sentry.scrub";

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    ...sharedSentryOptions,
    environment: process.env.NEXT_PUBLIC_VERCEL_ENV ?? process.env.NODE_ENV,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    beforeSend: (event) => scrubEvent(event),
    beforeSendTransaction: (event) => scrubEvent(event),
  });
}

// Lets Sentry attribute errors to the client-side navigation that caused
// them. Safe without init — the SDK no-ops when no client is configured.
export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
