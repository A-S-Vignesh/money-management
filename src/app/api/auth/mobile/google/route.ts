// POST /api/auth/mobile/google
//
// Mobile sign-in: trade a Google ID token (from native Google Sign-In SDK)
// for a Money Nest JWT that the mobile app stores in SecureStore and sends
// as `Authorization: Bearer <token>` on every subsequent request. The ID
// token is minted for our client id and delivered in-process by the SDK, so
// no deep link (and no PKCE) is involved on this path.
//
// User provisioning is shared with the web and the OAuth relay, so first-time
// mobile users get the same Deleted Account + Main Wallet bootstrap.

import { createMobileSession, verifyGoogleIdToken } from "@/lib/mobileAuth";
import { findOrCreateGoogleUser } from "@/lib/provisionUser";
import { z } from "zod";

const bodySchema = z.object({
  idToken: z.string().min(10, "idToken is required").max(4096),
});

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(req: Request) {
  let parsed;
  try {
    const body = await req.json();
    parsed = bodySchema.safeParse(body);
  } catch {
    return Response.json(
      { success: false, type: "error", message: "Invalid JSON body" },
      { status: 400 },
    );
  }
  if (!parsed.success) {
    return Response.json(
      {
        success: false,
        type: "error",
        message: "idToken is required",
        errors: parsed.error.flatten().fieldErrors,
      },
      { status: 422 },
    );
  }

  try {
    const profile = await verifyGoogleIdToken(parsed.data.idToken);
    if (!profile) {
      return Response.json(
        {
          success: false,
          type: "error",
          message: "Could not verify Google ID token",
        },
        { status: 401 },
      );
    }

    const user = await findOrCreateGoogleUser({
      sub: profile.sub,
      email: profile.email,
      name: profile.name,
      picture: profile.picture,
    });
    if (!user) {
      return Response.json(
        {
          success: false,
          type: "error",
          message: "This email is linked to a different Google account.",
        },
        { status: 403 },
      );
    }

    const token = await createMobileSession(user, req.headers.get("user-agent"));

    return Response.json(
      {
        success: true,
        type: "success",
        data: {
          token,
          user: {
            _id: user._id.toString(),
            email: user.email,
            name: user.name,
            image: user.image,
          },
        },
      },
      { headers: NO_STORE },
    );
  } catch (err) {
    console.error("[mobile/google] sign-in failed", (err as Error)?.name);
    return Response.json(
      { success: false, type: "error", message: "Sign-in failed. Please try again." },
      { status: 500 },
    );
  }
}
