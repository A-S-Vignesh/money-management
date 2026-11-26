// lib/api.ts
// Thin fetch wrapper that attaches the Bearer token from the auth store
// and unwraps the web app's `{ success, data, message, errors }` envelope.
//
// Deliberately logs nothing: URLs carry account / holding ids and query
// filters, and the old 401 hint printed the full URL. Errors surface to the
// caller (toasts) and, in production, to Sentry with URLs scrubbed.

import { useAuth } from "./auth";
import { API_BASE_URL, CONFIG_ERROR_MESSAGE } from "./config";
import { useToast } from "./toast";

// RN's fetch has no timeout of its own — on a captive portal or a dead
// mobile link a request can hang until the OS gives up (minutes), leaving
// spinners up forever. 20 s is generous for every JSON route we call.
const DEFAULT_TIMEOUT_MS = 20_000;

export class ApiError extends Error {
  status: number;
  fields?: Record<string, string[]>;
  constructor(message: string, status: number, fields?: Record<string, string[]>) {
    super(message);
    this.status = status;
    this.fields = fields;
  }
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

interface Options {
  method?: Method;
  body?: unknown;
  // Append search params (skips undefined/null entries automatically).
  query?: Record<string, string | number | boolean | undefined | null>;
  // For routes that don't return the envelope (e.g. raw blob exports).
  raw?: boolean;
  // Override the auto-Bearer behaviour — pass `false` for public endpoints.
  withAuth?: boolean;
  // Send this bearer instead of the store's (logout runs after the store
  // may already have been cleared).
  token?: string | null;
  // By default we unwrap `.data` out of the envelope. Set `envelope: true`
  // to receive the full `{ success, data, pagination, summary, ... }` blob,
  // e.g. for endpoints that return pagination alongside the data array.
  envelope?: boolean;
  signal?: AbortSignal;
  // Per-call timeout; uploads pass a longer one.
  timeoutMs?: number;
  // Best-effort calls (logout, push unregister) must not trigger the global
  // "401 → sign out" path — a 401 there just means "already revoked".
  signOutOn401?: boolean;
}

function buildUrl(base: string, path: string, query?: Options["query"]): string {
  const url = new URL(path, base);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === "") continue;
      url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

// Merge the caller's AbortSignal (React Query cancellation) with our own
// timeout. AbortSignal.any isn't available on Hermes, so wire it by hand.
function withTimeout(callerSignal: AbortSignal | undefined, ms: number) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);
  const onCallerAbort = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener("abort", onCallerAbort);
  }
  return {
    signal: controller.signal,
    didTimeOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    },
  };
}

export async function api<T = unknown>(
  path: string,
  opts: Options = {},
): Promise<T> {
  const {
    method = "GET",
    body,
    query,
    raw,
    envelope: keepEnvelope = false,
    withAuth = true,
    token: explicitToken,
    signal,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    signOutOn401 = true,
  } = opts;

  if (!API_BASE_URL) throw new ApiError(CONFIG_ERROR_MESSAGE, 0);

  // Multipart uploads (file imports) pass a FormData body: don't JSON-encode it
  // and don't set Content-Type — fetch must set the multipart boundary itself.
  const isForm =
    typeof FormData !== "undefined" && body instanceof FormData;

  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (body !== undefined && !isForm) headers["Content-Type"] = "application/json";
  if (withAuth) {
    const token =
      explicitToken !== undefined ? explicitToken : useAuth.getState().token;
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  const timeout = withTimeout(signal, timeoutMs);
  try {
    let res: Response;
    try {
      res = await fetch(buildUrl(API_BASE_URL, path, query), {
        method,
        headers,
        body:
          body === undefined
            ? undefined
            : isForm
              ? (body as FormData)
              : JSON.stringify(body),
        signal: timeout.signal,
      });
    } catch (err) {
      if (timeout.didTimeOut()) {
        throw new ApiError("The server took too long to respond. Try again.", 0);
      }
      throw err; // caller abort (React Query) or a network failure
    }

    // 401 → token expired, revoked, or minted before the PKCE release; clear
    // local state and let the auth gate route back to Login. The toast
    // fires once (later 401s find no token) so the bounce isn't a mystery.
    if (res.status === 401 && withAuth) {
      if (signOutOn401 && useAuth.getState().token) {
        await useAuth.getState().signOut();
        useToast
          .getState()
          .info("Signed out", "Your session ended. Please sign in again.");
      }
      throw new ApiError("Your session has ended. Please sign in again.", 401);
    }

    if (raw) {
      if (!res.ok) throw new ApiError(`Request failed (${res.status})`, res.status);
      return res as unknown as T;
    }

    let json: unknown;
    try {
      json = await res.json();
    } catch {
      if (timeout.didTimeOut()) {
        throw new ApiError("The server took too long to respond. Try again.", 0);
      }
      throw new ApiError(`Bad response from server (${res.status})`, res.status);
    }

    const envelope = json as {
      success?: boolean;
      type?: string;
      message?: string;
      data?: unknown;
      errors?: Record<string, string[]>;
    };

    if (!res.ok || envelope.success === false || envelope.type === "error") {
      throw new ApiError(
        envelope.message || `Request failed (${res.status})`,
        res.status,
        envelope.errors,
      );
    }

    if (keepEnvelope) return envelope as T;

    // Some routes return data at the top level (dashboard, reports), others
    // nest it under `.data`. Prefer `.data` when present.
    return (envelope.data !== undefined ? envelope.data : envelope) as T;
  } finally {
    timeout.cleanup();
  }
}
