// app/api/accounts/recompute-all/route.ts
//
// POST → recompute every account's balance.
//
// Two ways to call this:
//   1. Logged-in user → recomputes only their own accounts (UI "fix all" action).
//   2. Cron / external job → send `Authorization: Bearer ${CRON_SECRET}` header
//      to recompute every account for every user. Run nightly to catch any drift.
//
// Set CRON_SECRET in .env to enable the cron path.
import { createHash, timingSafeEqual } from "node:crypto";
import { connectToDatabase } from "@/lib/mongodb";
import Account from "@/models/Account";
import {
  recomputeAccountBalance,
  recomputeAllBalancesForUser,
} from "@/lib/recomputeBalance";
import { getUserId } from "@/lib/mobileAuth";

// Uses node:crypto — Node.js runtime, not Edge.
export const runtime = "nodejs";

// Constant-time bearer check. Both sides are hashed first so the buffers are
// always equal-length (timingSafeEqual throws otherwise) and the comparison
// time leaks neither the secret's contents nor its length — a plain `===`
// short-circuits on the first differing byte.
function isCronRequest(authHeader: string | null): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || !authHeader) return false;
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(authHeader), digest(`Bearer ${secret}`));
}

export async function POST(req: Request) {
  try {
    // ── Path A: cron-secret bearer for system-wide sweep ──
    if (isCronRequest(req.headers.get("authorization"))) {
      await connectToDatabase();
      const allAccounts = await Account.find({}).select("_id").lean();
      let total = 0;
      let drifted = 0;
      let failed = 0;
      for (const acc of allAccounts) {
        try {
          const r = await recomputeAccountBalance(acc._id);
          total++;
          if (r.updated) drifted++;
        } catch (err) {
          failed++;
          console.error(`Cron recompute failed for ${acc._id}`, err);
        }
      }

      // Counts only — this response used to carry every user's per-account
      // balances, which a cron log or proxy has no business storing.
      return Response.json({
        message: `Recomputed ${total} accounts; ${drifted} drifted${failed ? `; ${failed} failed` : ""}`,
        type: "success",
        success: true,
        scope: "all-users",
        data: { total, drifted, failed },
      });
    }

    // ── Path B: logged-in user, only their accounts ──
    const userId = await getUserId(req);
    if (!userId) {
      return Response.json(
        { message: "Unauthorized", type: "error", success: false },
        { status: 401 },
      );
    }

    await connectToDatabase();
    const results = await recomputeAllBalancesForUser(userId);
    const drifted = results.filter((r) => r.updated);

    return Response.json({
      message: drifted.length
        ? `Corrected ${drifted.length} of ${results.length} accounts`
        : `All ${results.length} accounts already correct`,
      type: "success",
      success: true,
      scope: "user",
      data: { total: results.length, drifted: drifted.length, results },
    });
  } catch (error) {
    console.error("POST /api/accounts/recompute-all error:", error);
    return Response.json(
      { message: "Failed to recompute balances", type: "error", success: false },
      { status: 500 },
    );
  }
}
