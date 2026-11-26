import type { NextConfig } from "next";
// Config-only entry point: keeps the runtime SDK out of next.config
// evaluation (the root import is deprecated for this and slows startup).
import { withSentryConfig } from "@sentry/nextjs/config";

const isDev = process.env.NODE_ENV === "development";

// Baseline CSP. Next.js needs 'unsafe-inline' for hydration scripts and
// inline styles; tighten with nonces later. 'unsafe-eval' is only needed by
// the dev server (React Refresh / eval source maps) — production bundles
// don't eval, so allowing it there would only widen the XSS blast radius.
//
// No Sentry host in connect-src: the browser SDK posts to the same-origin
// `/monitoring` tunnel (tunnelRoute below), which the server forwards.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://lh3.googleusercontent.com",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "upgrade-insecure-requests",
].join("; ");

const nextConfig: NextConfig = {
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "lh3.googleusercontent.com",
        port: "",
        pathname: "/**",
        search: "",
      },
    ],
  },

  // Don't advertise the framework in every response.
  poweredByHeader: false,

  // PWA security headers
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // Force HTTPS for 2 years on every subdomain. Safe for SaaS.
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          // Disable powerful browser features we don't use.
          {
            key: "Permissions-Policy",
            value:
              "camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=()",
          },
          { key: "Content-Security-Policy", value: csp },
        ],
      },
      {
        // Every API response is per-user financial data. `no-store` keeps it
        // out of the browser's HTTP cache / bfcache, shared proxies and CDNs
        // (a cached /api/dashboard on a shared computer outlives sign-out).
        source: "/api/(.*)",
        headers: [{ key: "Cache-Control", value: "no-store, max-age=0" }],
      },
      {
        source: "/sw.js",
        headers: [
          {
            key: "Content-Type",
            value: "application/javascript; charset=utf-8",
          },
          {
            key: "Cache-Control",
            value: "no-cache, no-store, must-revalidate",
          },
          {
            key: "Content-Security-Policy",
            value: "default-src 'self'; script-src 'self'",
          },
        ],
      },
    ];
  },
};

// Source maps are uploaded only when all three credentials are present
// (typically just the Vercel production build). Everywhere else the plugin
// skips upload entirely, so local/CI builds need no Sentry account.
const canUploadSourceMaps = Boolean(
  process.env.SENTRY_AUTH_TOKEN &&
    process.env.SENTRY_ORG &&
    process.env.SENTRY_PROJECT,
);

export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: true,
  telemetry: false,
  sourcemaps: {
    disable: !canUploadSourceMaps,
    // Don't ship .map files publicly after upload.
    deleteSourcemapsAfterUpload: true,
  },
  widenClientFileUpload: canUploadSourceMaps,
  // Same-origin relay for browser events. Outside the proxy matcher
  // (/api, /dashboard), so it isn't rate-limited or CSRF-checked, and the
  // CSP needs no Sentry hosts.
  tunnelRoute: "/monitoring",
  webpack: {
    treeshake: { removeDebugLogging: true },
  },
});
