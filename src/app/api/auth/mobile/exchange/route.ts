// POST /api/auth/mobile/exchange  { code, code_verifier }
//
// Final step of the mobile OAuth relay (PKCE). The app redeems the single-use
// code it received on its deep link together with the code_verifier that
// never left the device, and gets its bearer JWT back over HTTPS. An app
// that intercepted the `moneynest://auth?code=…` link can't produce the
// verifier, and a failed attempt burns the code.

import { z } from "zod";
import User from "@/models/User";
import {
  createMobileSession,
  redeemMobileAuthCode,
} from "@/lib/mobileAuth";
import { connectToDatabase } from "@/lib/mongodb";

const bodySchema = z.object({
  code: z.string().min(1).max(128),
  code_verifier: z.string().min(1).max(128),
});

const NO_STORE = { "Cache-Control": "no-store" };

function fail(status: number, message: string): Response {
  return Response.json(
    { success: false, type: "error", message },
    { status, headers: NO_STORE },
  );
}

export async function POST(req: Request) {
  let parsed;
  try {
    parsed = bodySchema.safeParse(await req.json());
  } catch {
    return fail(400, "Invalid JSON body");
  }
  if (!parsed.success) return fail(400, "code and code_verifier are required");

  try {
    const userId = await redeemMobileAuthCode(
      parsed.data.code,
      parsed.data.code_verifier,
    );
    if (!userId) {
      return fail(401, "This sign-in link has expired or was already used. Please sign in again.");
    }

    await connectToDatabase();
    const user = await User.findById(userId).select("email name image").lean();
    if (!user) return fail(401, "Account not found. Please sign in again.");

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
    console.error("[mobile/exchange] failed", (err as Error)?.name);
    return fail(500, "Sign-in failed. Please try again.");
  }
}
