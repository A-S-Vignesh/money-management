# Money Nest

A personal-finance app for tracking accounts, transactions, budgets, savings
goals and investments — with reports, budget/goal alerts, bank-statement
import, CSV/JSON export, and web + mobile push notifications.

- **Web app** (this repo root): Next.js 16 App Router, installable as a PWA.
- **Mobile app** ([`mobile/`](mobile/)): Expo / React Native client for the
  same API — see [`mobile/README.md`](mobile/README.md).

## Stack

| Area          | Tech                                                                 |
| ------------- | -------------------------------------------------------------------- |
| Framework     | Next.js 16 (App Router, Turbopack), React 19, TypeScript             |
| Auth          | next-auth v4 (Google OAuth) for web; PKCE relay + revocable bearer JWTs for mobile |
| Data          | MongoDB via mongoose 8 (multi-document transactions for money writes) |
| Validation    | zod 4                                                                |
| Client state  | TanStack React Query, zustand                                        |
| UI            | Tailwind CSS 4, lucide-react, recharts, next-themes                  |
| Notifications | web-push (VAPID) for browsers, Expo push API for the mobile app      |
| Monitoring    | Sentry (`@sentry/nextjs`, optional)                                  |
| Tests / lint  | vitest, ESLint 9 flat config (eslint-config-next, typescript-eslint) |
| Hosting       | Vercel (+ Vercel Cron)                                               |

## Local setup

Prerequisites: **Node.js 22**, npm, and MongoDB 6+ (or an Atlas cluster).

```bash
npm install
cp .env.example .env.local   # then fill in the required values
npm run dev                  # http://localhost:3000
```

### Run MongoDB as a single-node replica set

Money writes (transactions, transfers, imports, account deletion) run inside
MongoDB multi-document transactions via `runInTransaction()`
(`src/lib/mongoTransaction.ts`). Transactions need a replica set — a plain
standalone `mongod` only works in development, without atomicity, and the
server **refuses** those writes in production. Atlas clusters are always
replica sets; locally, start a one-node set:

```bash
# Docker
docker run -d --name mongo -p 27017:27017 mongo:7 --replSet rs0 --bind_ip_all
docker exec mongo mongosh --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"localhost:27017"}]})'

# or a local install
mongod --replSet rs0 --dbpath ./data
mongosh --eval 'rs.initiate()'
```

Then use `MONGODB_URI=mongodb://localhost:27017/moneynest?replicaSet=rs0`.

### Google OAuth

Create an OAuth client (Google Cloud Console → Credentials → Web application)
and add these authorized redirect URIs:

- `http://localhost:3000/api/auth/callback/google` (web)
- `http://localhost:3000/api/auth/mobile/callback` (mobile sign-in relay)

plus the same paths on your production domain.

## Environment variables

Every variable is documented in [`.env.example`](.env.example). The server
validates them at boot (`src/lib/env.ts`, called from
`src/instrumentation.ts`): in production a missing or invalid required value
stops the server with a list of variable **names**; in development it only
logs. Summary:

- **Required:** `MONGODB_URI`, `NEXTAUTH_SECRET` (≥32 chars),
  `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
- **Required in production:** `NEXTAUTH_URL`, `CRON_SECRET`
- **Optional:** mobile (`MOBILE_JWT_SECRET`, `MOBILE_AUTH_BASE_URL`,
  `EXPO_ACCESS_TOKEN`), account-number protection
  (`ACCOUNT_NUMBER_HMAC_KEY`, `ACCOUNT_NUMBER_ENC_KEY`), web push
  (`NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`),
  rate limiting (`UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`),
  Sentry (`SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_AUTH_TOKEN`,
  `SENTRY_ORG`, `SENTRY_PROJECT`), SEO (`NEXT_PUBLIC_SITE_URL`)

## Scripts

| Command              | What it does                                        |
| -------------------- | --------------------------------------------------- |
| `npm run dev`        | Dev server (Turbopack)                              |
| `npm run https`      | Dev server over HTTPS (needed to test push / PWA on LAN devices) |
| `npm run build`      | Production build                                    |
| `npm start`          | Serve the production build                          |
| `npm run lint`       | ESLint (flat config, `eslint.config.mjs`)           |
| `npm test`           | vitest, single run                                  |
| `npm run test:watch` | vitest, watch mode                                  |
| `npm run typecheck`  | Type-check (`tsc --noEmit`)                         |
| `npm run mobile`     | Start the Expo app (runs `pnpm start` in `mobile/`) |

CI (`.github/workflows/ci.yml`) runs typecheck, lint and tests for the web
app and a type-check of the mobile app on every push and pull request.

## Deployment (Vercel)

1. Import the repo in Vercel (framework preset: Next.js; npm is detected from
   `package-lock.json`).
2. Set the environment variables from `.env.example` for **Production** (and
   Preview as needed). `NEXTAUTH_URL` must be the production URL.
3. **Cron:** `vercel.json` schedules `GET /api/cron/notifications` daily at
   08:00 UTC (budget ≥80%/100%, goal deadlines within 7 days, overdrawn
   accounts). Vercel sends `Authorization: Bearer $CRON_SECRET`
   automatically when `CRON_SECRET` is set; the endpoint rejects every call
   if it isn't. Trigger manually with
   `curl -H "Authorization: Bearer $CRON_SECRET" https://<host>/api/cron/notifications`.
4. **Sentry (optional):** create a Next.js project in Sentry, set
   `SENTRY_DSN` + `NEXT_PUBLIC_SENTRY_DSN`, and — for readable stack traces —
   `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` (source maps are
   uploaded only when all three are present). Browser events go through the
   same-origin `/monitoring` tunnel, so the CSP needs no Sentry hosts.
5. Use a MongoDB **replica set** (any Atlas tier).

## Mobile app

The Expo app in [`mobile/`](mobile/) talks to this backend's `/api/*` routes
with a bearer token. Sign-in goes through `/api/auth/mobile/*` (Google OAuth
relay with PKCE; the token never travels in the deep link), and push
notifications register an Expo push token via
`POST /api/notifications/mobile-token`. It uses pnpm and its own lockfile —
see [`mobile/README.md`](mobile/README.md).

## Security notes

- **AuthN/Z:** every API route resolves the caller with `getUserId()`
  (NextAuth cookie or mobile bearer JWT backed by a revocable
  `MobileSession` row) and scopes every query by `userId`.
- **Edge proxy** (`src/proxy.ts`, Next 16's middleware): auth gate for
  `/dashboard`, CSRF Origin check for cookie-authenticated writes, and rate
  limiting (Upstash Redis when configured).
- **Headers** (`next.config.ts`): CSP (`'unsafe-eval'` only in development),
  HSTS, `X-Frame-Options: DENY`, `nosniff`, Permissions-Policy, and
  `Cache-Control: no-store` on every `/api/*` response.
- **Push SSRF protection:** web-push subscriptions are accepted only for
  known push-service hosts over https with correctly sized keys; requests
  time out after 5 s.
- **Sensitive data:** bank account numbers are stored as last-4 + keyed HMAC
  (optional AES-256-GCM). Sentry is configured with `sendDefaultPii: false`,
  scrubs cookies, auth headers, request bodies and query strings, and has
  no session replay or tracing. The service worker never caches `/api/*`
  or authenticated pages, and sign-out clears its caches and this browser's
  push subscription.
- **Privacy rights:** `GET /api/account/export` (full JSON export, no
  secrets/tokens) and `DELETE /api/account/delete` (erases all user data,
  mobile sessions and push registrations in one transaction).
- Real statements for importer testing belong in `private/` (git-ignored) —
  never commit personal financial data.
