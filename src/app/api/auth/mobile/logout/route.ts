// POST /api/auth/mobile/logout   (Authorization: Bearer <token>)
//
// Revokes the MobileSession behind this bearer token, so the token stops
// working server-side immediately — not just when the app forgets it.
// Idempotent: an already-revoked token gets 401, which the app treats as
// "already signed out".

import { revokeMobileSession, verifyMobileJwt } from "@/lib/mobileAuth";

export async function POST(req: Request) {
  const header = req.headers.get("authorization");
  const payload = header?.startsWith("Bearer ")
    ? verifyMobileJwt(header.slice("Bearer ".length).trim())
    : null;
  if (!payload) {
    return Response.json(
      { success: false, type: "error", message: "Unauthorized" },
      { status: 401 },
    );
  }

  try {
    await revokeMobileSession(payload);
    return Response.json({ success: true, type: "success", message: "Signed out" });
  } catch (err) {
    console.error("[mobile/logout] failed", (err as Error)?.name);
    return Response.json(
      { success: false, type: "error", message: "Couldn't sign out. Please try again." },
      { status: 500 },
    );
  }
}
