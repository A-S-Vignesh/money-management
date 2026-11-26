// lib/sentry.ts
// Crash reporting. Off unless EXPO_PUBLIC_SENTRY_DSN is set at build time
// (inlined by babel-preset-expo), so local dev and forks send nothing.
//
// Privacy: this is a finance app, so events are scrubbed before they leave
// the device — no default PII (IP, cookies), no user object, Authorization
// headers dropped, and anything that looks like a bearer/JWT, OAuth code /
// verifier, Expo push token or email is filtered out of messages, URLs and
// breadcrumbs. HTTP breadcrumbs lose their query strings entirely (they
// carry account ids and search filters), console breadcrumbs are dropped.
//
// Source maps: NOT uploaded yet. Enabling that needs the Sentry config
// plugin (`["@sentry/react-native/expo", { organization, project }]` in
// app.config plugins), `getSentryExpoConfig` in metro.config.js, a
// SENTRY_AUTH_TOKEN EAS secret, and `'@sentry/cli': true` under allowBuilds
// in pnpm-workspace.yaml. It's left out so EAS builds don't fail without
// the token. Stack traces still arrive, just minified.

import * as Sentry from "@sentry/react-native";
import Constants from "expo-constants";

let initialized = false;

const SENSITIVE_PARAM_RE =
  /([?&#;](?:code|code_verifier|code_challenge|token|access_token|id_token|refresh_token|state|returnTo|email)=)[^&#\s]*/gi;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._~+/=-]+/gi;
const JWT_RE = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
const EXPO_PUSH_TOKEN_RE = /Expo(?:nent)?PushToken\[[^\]]*\]/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

export function scrubString(s: string): string {
  return s
    .replace(SENSITIVE_PARAM_RE, "$1[Filtered]")
    .replace(BEARER_RE, "Bearer [Filtered]")
    .replace(JWT_RE, "[Filtered JWT]")
    .replace(EXPO_PUSH_TOKEN_RE, "[Filtered push token]")
    .replace(EMAIL_RE, "[Filtered email]");
}

function stripQuery(url: string): string {
  return url.replace(/[?#].*$/, "");
}

function scrubEvent(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
  delete event.user;
  if (event.request) {
    if (event.request.headers) {
      for (const h of Object.keys(event.request.headers)) {
        if (/^(authorization|cookie|x-csrf-token)$/i.test(h)) delete event.request.headers[h];
      }
    }
    delete event.request.cookies;
    delete event.request.data;
    if (event.request.url) event.request.url = stripQuery(event.request.url);
    delete event.request.query_string;
  }
  if (event.message) event.message = scrubString(event.message);
  for (const ex of event.exception?.values ?? []) {
    if (ex.value) ex.value = scrubString(ex.value);
  }
  return event;
}

function scrubBreadcrumb(b: Sentry.Breadcrumb): Sentry.Breadcrumb | null {
  // console.* can print anything (and our own logs are stripped in prod).
  if (b.category === "console") return null;
  if (b.message) b.message = scrubString(b.message);
  if (b.data) {
    const data = { ...b.data };
    if (typeof data.url === "string") data.url = stripQuery(data.url);
    for (const key of ["from", "to"]) {
      if (typeof data[key] === "string") data[key] = scrubString(data[key] as string);
    }
    delete data.request_body;
    delete data.response_body;
    b.data = data;
  }
  return b;
}

export function initSentry(): void {
  if (initialized) return;
  const dsn = process.env.EXPO_PUBLIC_SENTRY_DSN;
  if (!dsn) return;
  Sentry.init({
    dsn,
    sendDefaultPii: false,
    environment:
      (Constants.expoConfig?.extra?.appEnv as string | undefined) ??
      (__DEV__ ? "development" : "production"),
    // Errors only — no performance tracing / replays of financial screens.
    tracesSampleRate: 0,
    attachScreenshot: false,
    attachViewHierarchy: false,
    beforeSend: (event) => scrubEvent(event),
    beforeBreadcrumb: (b) => scrubBreadcrumb(b),
  });
  initialized = true;
}

/** Report a handled error (error boundaries, global handler). No-op when
 *  Sentry isn't configured. */
export function reportError(error: unknown, context?: Record<string, unknown>): void {
  if (!initialized) return;
  Sentry.captureException(error, context ? { extra: context } : undefined);
}
