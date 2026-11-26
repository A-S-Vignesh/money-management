// GET /api/auth/mobile/callback?code=...&state=...
//
// Google's redirect target. We:
//   1. Verify the state token we signed in /start (no CSRF, no expiry).
//   2. Exchange the auth code for tokens with Google (server-to-server).
//   3. Verify the returned id_token's issuer, audience and email_verified.
//   4. Find-or-create the user (shared provisioning, see lib/provisionUser).
//   5. Issue a single-use code bound to the app's PKCE challenge.
//   6. Return an HTML page that redirects to the app's deep link with ONLY
//      that code (window.location.replace — most browsers refuse to
//      Location: a non-http(s) scheme directly, but client-side navigation
//      works). The app redeems it at POST /api/auth/mobile/exchange.
//
// expo-web-browser's openAuthSessionAsync watches for the redirect target
// and closes the in-app browser as soon as it sees a URL matching the
// app's returnTo prefix.

import {
  issueMobileAuthCode,
  verifyGoogleIdToken,
  verifyMobileState,
  publicBaseUrl,
} from "@/lib/mobileAuth";
import { findOrCreateGoogleUser } from "@/lib/provisionUser";

// These pages are per-request and (for the bounce) carry a live sign-in
// code: never cache them, never leak the URL via Referer.
const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// JSON.stringify alone is NOT safe inside <script>: it leaves `</script>`
// and U+2028/U+2029 intact. Escape them so the value can never terminate
// the script element or break the JS string.
function jsonForScript(value: string): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function errorPage(message: string): Response {
  // Browsers stay on this page — there's no app deep link to bounce to
  // when something fails before we have a verified state.
  const html = `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign-in failed</title>
<style>body{font:14px/1.4 system-ui;padding:32px;max-width:480px;margin:0 auto;color:#111}h1{font-size:18px;margin:0 0 12px;color:#b91c1c}</style>
</head><body><h1>Sign-in failed</h1><p>${escapeHtml(message)}</p>
<p>Close this window and try again.</p></body></html>`;
  return new Response(html, { status: 400, headers: PAGE_HEADERS });
}

function bouncePage(returnUrl: string): Response {
  // <meta refresh> for browsers that block JS in inline scripts; the
  // <a> + <script> are the modern paths. All three converge on the same URL.
  const attr = escapeHtml(returnUrl);
  const html = `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="0; url=${attr}">
<title>Returning to app…</title>
<style>body{font:14px/1.4 system-ui;padding:32px;max-width:480px;margin:0 auto;color:#111;text-align:center}a{color:#4f46e5;font-weight:600}</style>
</head><body><p>Returning to the Money Nest app…</p>
<p><a href="${attr}">Tap here if the app doesn't open automatically</a></p>
<script>window.location.replace(${jsonForScript(returnUrl)})</script>
</body></html>`;
  return new Response(html, { status: 200, headers: PAGE_HEADERS });
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const stateParam = url.searchParams.get("state");
  const googleError = url.searchParams.get("error");

  if (googleError) {
    return errorPage(
      googleError === "access_denied"
        ? "Sign-in was cancelled."
        : "Google couldn't complete the sign-in.",
    );
  }
  if (!code || !stateParam) {
    return errorPage("Missing code or state from Google.");
  }

  const state = verifyMobileState(stateParam);
  if (!state) {
    return errorPage(
      "Invalid or expired sign-in state. Start the sign-in flow again.",
    );
  }

  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    return errorPage("Sign-in is temporarily unavailable.");
  }

  try {
    // Step 2: server-to-server code exchange (the client secret never leaves
    // the backend; that's the whole reason we relay). This redirect_uri MUST
    // be byte-identical to the one /start sent — both use publicBaseUrl() so
    // they match even behind a tunnel.
    const callbackUrl = `${publicBaseUrl(req)}/api/auth/mobile/callback`;
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: callbackUrl,
        grant_type: "authorization_code",
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!tokenRes.ok) {
      // Google's error body can echo request details — log the status only.
      console.error("[mobile/callback] Google token exchange failed", tokenRes.status);
      return errorPage("Couldn't complete sign-in with Google. Please try again.");
    }
    const tokens = (await tokenRes.json()) as { id_token?: string };
    if (!tokens.id_token) {
      return errorPage("Google didn't return an ID token. Try again.");
    }

    // Step 3: verify the id_token's issuer, audience and email_verified.
    const profile = await verifyGoogleIdToken(tokens.id_token);
    if (!profile) {
      return errorPage("Could not verify your Google account.");
    }

    // Step 4: find-or-create user.
    const user = await findOrCreateGoogleUser({
      sub: profile.sub,
      email: profile.email,
      name: profile.name,
      picture: profile.picture,
    });
    if (!user) {
      return errorPage(
        "This email is linked to a different Google account. Sign in with the original account.",
      );
    }

    // Step 5: single-use code bound to the PKCE challenge from /start.
    const authCode = await issueMobileAuthCode(
      user._id.toString(),
      state.codeChallenge,
    );

    // Step 6: build the deep-link return URL by hand.
    //
    // We MUST NOT use `new URL(state.returnTo)` here — for non-special schemes
    // like `exp://` and `moneynest://`, Node's URL parser treats the URL as
    // opaque and `.toString()` doesn't roundtrip cleanly. returnTo is an
    // exact allow-listed URL with no query string, and the code is
    // base64url, so plain concatenation is safe.
    return bouncePage(`${state.returnTo}?code=${authCode}`);
  } catch (err) {
    console.error("[mobile/callback] sign-in failed", (err as Error)?.name);
    return errorPage("Something went wrong while signing you in. Please try again.");
  }
}
