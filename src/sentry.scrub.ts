// sentry.scrub.ts
//
// Privacy filter shared by the server, edge and browser Sentry configs.
//
// This is a personal-finance app: request bodies carry amounts, account
// names and statement rows; query strings carry date ranges and filters;
// cookies/Authorization carry live session credentials. None of that may
// leave our infrastructure in an error report. `sendDefaultPii: false`
// already stops the SDK from attaching IPs and cookies by default — this is
// the belt-and-braces layer that strips anything an integration (or a future
// SDK default) still attaches before the event is sent.
import type { Breadcrumb, Event } from "@sentry/nextjs";

const SENSITIVE_HEADERS = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "x-forwarded-for",
  "x-real-ip",
  "cf-connecting-ip",
  "true-client-ip",
  "x-vercel-forwarded-for",
  "x-vercel-proxy-signature",
  "x-vercel-oidc-token",
]);

// Drop the query string (and fragment) from a URL, keeping origin + path so
// the report still says WHICH route failed.
export function stripQuery(url: string): string {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

function scrubBreadcrumb(crumb: Breadcrumb): Breadcrumb {
  if (crumb.data) {
    const data = { ...crumb.data };
    for (const key of ["url", "from", "to"]) {
      if (typeof data[key] === "string") data[key] = stripQuery(data[key]);
    }
    // fetch/xhr breadcrumbs can carry request/response bodies in some setups.
    delete data.body;
    delete data.request_body;
    delete data.response_body;
    crumb.data = data;
  }
  return crumb;
}

export function scrubEvent<T extends Event>(event: T): T {
  if (event.request) {
    const req = event.request;
    delete req.cookies;
    delete req.data;
    delete req.query_string;
    if (typeof req.url === "string") req.url = stripQuery(req.url);
    if (req.headers) {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (!SENSITIVE_HEADERS.has(k.toLowerCase())) headers[k] = v;
      }
      req.headers = headers;
    }
  }

  // Keep only the opaque user id if something set one; never email/IP.
  if (event.user) {
    event.user = event.user.id ? { id: event.user.id } : {};
  }

  if (event.breadcrumbs) {
    event.breadcrumbs = event.breadcrumbs.map(scrubBreadcrumb);
  }

  return event;
}

// Errors only, no performance tracing: spans would record DB statements and
// URLs with financial filters, and we don't need APM to find crashes.
export const sharedSentryOptions = {
  sendDefaultPii: false,
  tracesSampleRate: 0,
  // Tag events with the deploy so Sentry can group regressions by release.
  environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV,
} as const;
