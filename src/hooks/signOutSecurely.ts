"use client";

// Sign-out that also scrubs what this browser keeps on the user's behalf.
//
// next-auth's signOut() only clears the session cookie. On a shared or
// public computer that leaves behind:
//   • Cache Storage written by the service worker (public pages and static
//     assets today, but older SW versions cached /dashboard HTML too), and
//   • this browser's Web Push subscription, which would keep delivering the
//     previous user's budget/balance alerts to whoever uses it next.
//
// Every cleanup step is best-effort and time-boxed: a hung browser API or a
// failed request must never stop the user from signing out.
import { signOut, type SignOutParams } from "next-auth/react";

const STEP_TIMEOUT_MS = 2000;

function timeBoxed<T>(p: Promise<T>): Promise<T | undefined> {
  return Promise.race([
    p.catch(() => undefined),
    new Promise<undefined>((resolve) => setTimeout(resolve, STEP_TIMEOUT_MS)),
  ]);
}

async function removePushSubscription(): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration();
  const sub = await registration?.pushManager?.getSubscription();
  if (!sub) return;
  // Server row first — it needs the still-valid session cookie.
  await fetch("/api/notifications/subscribe", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint: sub.endpoint }),
  }).catch(() => {});
  await sub.unsubscribe().catch(() => false);
}

async function clearCaches(): Promise<void> {
  navigator.serviceWorker?.controller?.postMessage({ type: "CLEAR_CACHES" });
  if (typeof caches === "undefined") return;
  const keys = await caches.keys();
  await Promise.all(keys.map((k) => caches.delete(k)));
}

export async function signOutSecurely(options?: SignOutParams<true>) {
  if (typeof window !== "undefined") {
    await timeBoxed(removePushSubscription());
    await timeBoxed(clearCaches());
  }
  return signOut(options);
}
