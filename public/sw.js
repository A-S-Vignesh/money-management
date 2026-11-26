// Bump on every change to this file's caching rules: the activate handler
// deletes every cache whose name isn't the current one.
const CACHE_NAME = "money-nest-cache-v4";

// The offline fallback is the Next.js route /offline (there is no
// /offline.html). Precaching a missing URL makes cache.addAll() reject,
// which fails the whole install: the SW never activates, no offline page is
// served, and navigator.serviceWorker.ready never resolves — which is what
// made "Enable push notifications" hang.
const OFFLINE_URL = "/offline";

// Precache only public, non-personalised assets. Authenticated HTML
// (/dashboard/*) is never cached: on a shared device it would outlive
// sign-out and show the previous user's finances offline.
const PRECACHE_ASSETS = [
  "/",
  OFFLINE_URL,
  "/web-app-manifest-192x192.png",
  "/web-app-manifest-512x512.png",
];

// Install event → cache files
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      // `reload` bypasses the HTTP cache so we precache fresh copies.
      .then((cache) =>
        cache.addAll(
          PRECACHE_ASSETS.map((url) => new Request(url, { cache: "reload" })),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

// Activate event → cleanup old caches (including v3, which may hold cached
// /dashboard pages from before this policy).
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.map((key) => key !== CACHE_NAME && caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

// The page can ask us to drop every cache (sign-out does this as well as
// clearing caches itself, in case a fetch is mid-flight).
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "CLEAR_CACHES") {
    event.waitUntil(
      caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))),
    );
  }
});

// Routes whose responses are per-user and must never be cached.
function isPrivatePath(pathname) {
  return (
    pathname === "/dashboard" ||
    pathname.startsWith("/dashboard/") ||
    pathname.startsWith("/api/") ||
    pathname === "/login" ||
    pathname.startsWith("/monitoring")
  );
}

// Only cache plain successful same-origin responses that don't opt out.
function isCacheable(response) {
  if (!response || !response.ok || response.type !== "basic") return false;
  if (response.redirected) return false; // e.g. /dashboard → /login bounce
  const cc = response.headers.get("Cache-Control") || "";
  return !/no-store|private/i.test(cc);
}

function putInCache(request, response) {
  const clone = response.clone();
  caches
    .open(CACHE_NAME)
    .then((cache) => cache.put(request, clone))
    .catch(() => {});
}

// Fetch event strategy:
//  - API calls / private pages / RSC payloads → network-only, never cached
//  - Next.js static chunks (_next/static)     → cache-first (immutable, hashed)
//  - Navigation (public HTML pages)           → network-first, fallback to cache, then /offline
//  - Static same-origin assets (img/font/…)   → network-first, fallback to cache
self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);

  // Only handle http/https
  if (!url.protocol.startsWith("http")) return;
  // Only handle GET
  if (request.method !== "GET") return;
  // Cross-origin (Google avatars, etc.) → let the browser handle it.
  if (url.origin !== self.location.origin) return;

  // React Server Component payloads carry per-user render data.
  const isRsc =
    request.headers.get("RSC") === "1" || url.searchParams.has("_rsc");

  // ── Private / personalised: network-only ─────────────────────────
  if (isPrivatePath(url.pathname) || isRsc) {
    if (request.mode === "navigate") {
      // Still show the offline page instead of the browser's error screen.
      event.respondWith(
        fetch(request).catch(() => caches.match(OFFLINE_URL)),
      );
    }
    return;
  }

  // ── Next.js immutable static assets: cache-first ─────────────────
  // These filenames are content-hashed, so if cached they're always valid.
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (isCacheable(response)) putInCache(request, response);
          return response;
        });
      }),
    );
    return;
  }

  // ── Navigation requests (public pages): network-first ────────────
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (isCacheable(response)) putInCache(request, response);
          return response;
        })
        .catch(() =>
          // Network failed → cached copy of this page, else offline page
          caches
            .match(request)
            .then((cached) => cached || caches.match(OFFLINE_URL)),
        ),
    );
    return;
  }

  // ── Static assets: network-first, cache fallback ─────────────────
  const dest = request.destination;
  const isStaticAsset =
    dest === "image" ||
    dest === "font" ||
    dest === "style" ||
    dest === "script" ||
    dest === "manifest";
  if (!isStaticAsset) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (isCacheable(response)) putInCache(request, response);
        return response;
      })
      .catch(() =>
        caches
          .match(request)
          .then((cached) => cached || Response.error()),
      ),
  );
});

// Push event → show notification
self.addEventListener("push", (event) => {
  const showNotification = async () => {
    let data = {};

    if (event.data) {
      try {
        data = event.data.json();
      } catch {
        // Fallback: try as plain text
        try {
          data = JSON.parse(event.data.text());
        } catch {
          data = {
            title: "Money Nest",
            body: event.data.text() || "You have a new notification",
          };
        }
      }
    }

    // Only ever open same-origin paths from a notification click.
    const url =
      typeof data.url === "string" && /^\/(?!\/)/.test(data.url)
        ? data.url
        : "/dashboard";

    const options = {
      body: data.body || "You have a new notification",
      icon: data.icon || "/web-app-manifest-192x192.png",
      badge: data.badge || "/web-app-manifest-192x192.png",
      vibrate: [100, 50, 100],
      data: {
        url,
        dateOfArrival: Date.now(),
      },
      actions: [
        { action: "open", title: "Open" },
        { action: "dismiss", title: "Dismiss" },
      ],
    };

    return self.registration.showNotification(
      data.title || "Money Nest",
      options,
    );
  };

  // Chrome REQUIRES event.waitUntil with a notification — must be called synchronously
  event.waitUntil(showNotification());
});

// Notification click → open app
self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  if (event.action === "dismiss") return;

  const url = event.notification.data?.url || "/dashboard";

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((clients) => {
        // Focus existing window if available
        for (const client of clients) {
          if (client.url.includes(url) && "focus" in client) {
            return client.focus();
          }
        }
        // Otherwise open new window
        return self.clients.openWindow(url);
      }),
  );
});
