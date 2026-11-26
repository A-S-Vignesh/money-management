// GET /api/auth/mobile/start?returnTo=<app deep link>&code_challenge=<S256>&code_challenge_method=S256
//
// Entry point of the mobile OAuth relay. The mobile app opens this URL in
// an in-app browser; we sign a short-lived state token carrying the app's
// return-URL and its PKCE code_challenge, then 302 to Google.
//
// Why a relay instead of letting the mobile app talk to Google directly?
// Google's Web OAuth client only accepts https:// (or http://localhost)
// redirect URIs — it rejects custom schemes like `moneynest://`. By routing
// Google's redirect through our backend, only our backend URL ever appears
// in Google's redirect-URI whitelist. The backend then bounces a single-use
// code (never a token) back to the app; see /callback and /exchange.

import {
  isAllowedReturnUrl,
  isValidCodeChallenge,
  signMobileState,
  publicBaseUrl,
} from "@/lib/mobileAuth";

function badRequest(message: string): Response {
  return new Response(message, {
    status: 400,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const returnTo = url.searchParams.get("returnTo");
  const codeChallenge = url.searchParams.get("code_challenge");
  const method = url.searchParams.get("code_challenge_method");

  if (!returnTo || !isAllowedReturnUrl(returnTo)) {
    return badRequest("returnTo must be the Money Nest app's sign-in link.");
  }
  // PKCE is mandatory: without it the code in the deep link could be
  // redeemed by whichever app intercepted it.
  if (method !== "S256" || !isValidCodeChallenge(codeChallenge)) {
    return badRequest(
      "A PKCE code_challenge (S256) is required. Update the app and try again.",
    );
  }

  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) {
    return new Response("Sign-in is temporarily unavailable.", { status: 500 });
  }

  // The callback URL must be registered in Google Cloud Console as an
  // authorised redirect URI on the Web OAuth client. publicBaseUrl() resolves
  // the public host even behind a tunnel (where url.origin would be localhost).
  const callbackUrl = `${publicBaseUrl(req)}/api/auth/mobile/callback`;

  const state = signMobileState({ returnTo, codeChallenge });

  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", callbackUrl);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", "openid email profile");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("access_type", "online");
  authUrl.searchParams.set("prompt", "select_account");

  return Response.redirect(authUrl.toString(), 302);
}
