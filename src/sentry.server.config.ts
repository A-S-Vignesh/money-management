// sentry.server.config.ts
//
// Sentry for the Node.js server runtime (route handlers, server components,
// proxy). Loaded from instrumentation register(). Entirely skipped when
// SENTRY_DSN is unset, so local dev and forks without a Sentry project pay
// nothing.
import * as Sentry from "@sentry/nextjs";
import { scrubEvent, sharedSentryOptions } from "./sentry.scrub";

const dsn = process.env.SENTRY_DSN;

if (dsn) {
  Sentry.init({
    dsn,
    ...sharedSentryOptions,
    beforeSend: (event) => scrubEvent(event),
    beforeSendTransaction: (event) => scrubEvent(event),
    beforeBreadcrumb: (crumb) => {
      // Console breadcrumbs on the server routinely include request context
      // logged by route handlers ("GET /api/... error:", err) — the error
      // itself is captured separately, so the log line adds risk, not value.
      if (crumb.category === "console") return null;
      return crumb;
    },
  });
}
