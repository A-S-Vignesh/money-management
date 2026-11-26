// lib/session.ts
// User-initiated logout. Order matters:
//   1. Unregister this device's Expo push token (needs the bearer token).
//   2. Revoke the server session (POST /api/auth/mobile/logout) so a copy of
//      the JWT lifted off the device stops working immediately.
//   3. Clear everything local (memory, query caches, SecureStore, exports).
// Steps 1–2 are best-effort with short timeouts: being offline must never
// block a user from signing out locally. A 401 means "already revoked".
//
// The automatic 401 path in api.ts skips 1–2 (the token is already dead)
// and goes straight to useAuth.signOut().

import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { unregisterServerPush } from "@/lib/notifications";

const LOGOUT_TIMEOUT_MS = 5_000;

let inFlight: Promise<void> | null = null;

export function logout(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const token = useAuth.getState().token;
    if (token) {
      await unregisterServerPush(token).catch(() => {});
      await api("/api/auth/mobile/logout", {
        method: "POST",
        token,
        timeoutMs: LOGOUT_TIMEOUT_MS,
        signOutOn401: false,
      }).catch(() => {});
    }
    await useAuth.getState().signOut();
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}
