// sentry.edge.config.ts
//
// Sentry for the Edge runtime (any route that opts into `runtime = "edge"`).
// Loaded from instrumentation register(). No-op when SENTRY_DSN is unset.
import * as Sentry from "@sentry/nextjs";
import { scrubEvent, sharedSentryOptions } from "./sentry.scrub";

const dsn = process.env.SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    ...sharedSentryOptions,
    beforeSend: (event) => scrubEvent(event),
    beforeSendTransaction: (event) => scrubEvent(event),
    beforeBreadcrumb: (crumb) => (crumb.category === "console" ? null : crumb),
  });
}
