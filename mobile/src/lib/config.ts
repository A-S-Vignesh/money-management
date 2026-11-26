// lib/config.ts
// Single source of truth for the backend URLs. app.config.ts resolves them
// at build time (EXPO_PUBLIC_* env → `extra`, falling back to the production
// deployment) and this module is the ONLY place the app reads them from —
// previously api.ts carried its own, different fallback host.
//
// Outside __DEV__ we refuse anything that isn't https: a release build
// pointed at http:// would send the bearer token (and every balance) in
// cleartext. A refused URL resolves to null and callers surface a config
// error instead of silently talking to the wrong server.

import Constants from "expo-constants";

type Extra = { apiBaseUrl?: unknown; authBaseUrl?: unknown };

function resolveBaseUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const url = raw.trim().replace(/\/+$/, "");
  if (/^https:\/\/[^/]+/i.test(url)) return url;
  // Plain http is only tolerated in dev (LAN IP / emulator backends).
  if (__DEV__ && /^http:\/\/[^/]+/i.test(url)) return url;
  return null;
}

const extra = (Constants.expoConfig?.extra ?? {}) as Extra;

/** JSON API host (dashboard, transactions, auth code exchange, …). */
export const API_BASE_URL = resolveBaseUrl(extra.apiBaseUrl);

/** OAuth relay host (the /api/auth/mobile/start page opened in the browser). */
export const AUTH_BASE_URL = resolveBaseUrl(extra.authBaseUrl);

export const CONFIG_ERROR_MESSAGE =
  "This build has no valid (https) server configured. Please update the app.";
