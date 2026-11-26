// app/api/account/delete/route.ts
//
// DELETE → permanently wipe the logged-in user and all their data.
// GDPR right-to-erasure compliance.
//
// Requires the user to send { confirmation: "DELETE" } in the body so a
// stray request can't nuke an account.
//
// Every delete runs inside runInTransaction(): atomic on a replica set
// (Atlas, or a local single-node replica set), with automatic retry on
// transient transaction errors. In production it refuses to run without
// transaction support rather than risk a half-deleted account.
//
// Mobile credentials are erased too: MobileSession rows (so every issued
// bearer JWT stops working immediately — getUserId() requires the row),
// pending MobileAuthCode rows, and MobilePushToken rows (so the deleted
// account's devices stop receiving pushes).
import User from "@/models/User";
import Account from "@/models/Account";
import Transaction from "@/models/Transaction";
import Budget from "@/models/Budget";
import Goal from "@/models/Goal";
import Holding from "@/models/Holding";
import Notification from "@/models/Notification";
import PushSubscription from "@/models/PushSubscription";
import MobileSession from "@/models/MobileSession";
import MobileAuthCode from "@/models/MobileAuthCode";
import MobilePushToken from "@/models/MobilePushToken";
import mongoose from "mongoose";
import { getUserId } from "@/lib/mobileAuth";
import { runInTransaction } from "@/lib/mongoTransaction";

export async function DELETE(req: Request) {
  try {
    const userId = await getUserId(req);
    if (!userId) {
      return Response.json(
        { message: "Unauthorized", type: "error", success: false },
        { status: 401 },
      );
    }

    // Typed confirmation check — defense against accidental requests
    let body: { confirmation?: unknown };
    try {
      body = (await req.json()) ?? {};
    } catch {
      body = {};
    }
    if (body.confirmation !== "DELETE") {
      return Response.json(
        {
          message: "Send { confirmation: \"DELETE\" } to confirm deletion",
          type: "error",
          success: false,
        },
        { status: 400 },
      );
    }

    const userObjectId = new mongoose.Types.ObjectId(userId);
    const filter = { userId: userObjectId };

    // `fn` may be retried on a transient error, so it only issues
    // idempotent deleteMany/deleteOne calls and returns fresh counts.
    // Sequential (not Promise.all): a transaction's session must not run
    // concurrent operations.
    const deleted = await runInTransaction(async (session) => {
      const opts = { session };
      const counts = {
        transactions: (await Transaction.deleteMany(filter, opts)).deletedCount,
        accounts: (await Account.deleteMany(filter, opts)).deletedCount,
        budgets: (await Budget.deleteMany(filter, opts)).deletedCount,
        goals: (await Goal.deleteMany(filter, opts)).deletedCount,
        holdings: (await Holding.deleteMany(filter, opts)).deletedCount,
        notifications: (await Notification.deleteMany(filter, opts)).deletedCount,
        pushSubscriptions: (await PushSubscription.deleteMany(filter, opts))
          .deletedCount,
        mobilePushTokens: (await MobilePushToken.deleteMany(filter, opts))
          .deletedCount,
        mobileSessions: (await MobileSession.deleteMany(filter, opts))
          .deletedCount,
        mobileAuthCodes: (await MobileAuthCode.deleteMany(filter, opts))
          .deletedCount,
      };
      // Finally, the user record itself
      await User.deleteOne({ _id: userObjectId }, opts);
      return counts;
    });

    // Clear the session cookie so the now-orphaned session can't be reused.
    // The client should also call signOut() after this returns.
    const res = Response.json({
      message: "Account permanently deleted",
      type: "success",
      success: true,
      data: deleted,
    });
    // Best-effort cookie nuke for both common NextAuth cookie names
    res.headers.append(
      "Set-Cookie",
      "next-auth.session-token=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax",
    );
    res.headers.append(
      "Set-Cookie",
      "__Secure-next-auth.session-token=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax",
    );
    return res;
  } catch (error) {
    console.error("DELETE /api/account/delete error:", error);
    return Response.json(
      { message: "Failed to delete account", type: "error", success: false },
      { status: 500 },
    );
  }
}
