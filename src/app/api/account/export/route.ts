// app/api/account/export/route.ts
//
// GET → return all of the logged-in user's data as a single JSON file.
// GDPR right-of-access compliance.
//
// What is deliberately NOT exported: credentials and capability tokens.
// Mobile sessions (revocation handles for bearer JWTs) and single-use auth
// codes are omitted entirely; push registrations are listed as devices
// (platform / browser push service, dates, preferences) without the push
// endpoint URL, its encryption keys, or the Expo push token — any of those
// would let whoever obtains the export file send notifications to the
// user's devices.
import { connectToDatabase } from "@/lib/mongodb";
import User from "@/models/User";
import Account from "@/models/Account";
import Transaction from "@/models/Transaction";
import Budget from "@/models/Budget";
import Goal from "@/models/Goal";
import Holding from "@/models/Holding";
import Notification from "@/models/Notification";
import PushSubscription from "@/models/PushSubscription";
import MobilePushToken from "@/models/MobilePushToken";
import mongoose from "mongoose";
import { getUserId } from "@/lib/mobileAuth";

// "https://fcm.googleapis.com/fcm/send/abc…" → "fcm.googleapis.com".
function pushServiceHost(endpoint: string): string | null {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return null;
  }
}

export async function GET(req: Request) {
  try {
    const userId = await getUserId(req);
    if (!userId) {
      return Response.json(
        { message: "Unauthorized", type: "error", success: false },
        { status: 401 },
      );
    }

    await connectToDatabase();
    const userObjectId = new mongoose.Types.ObjectId(userId);
    const filter = { userId: userObjectId };

    const [
      user,
      accounts,
      transactions,
      budgets,
      goals,
      holdings,
      notifications,
      pushSubscriptions,
      mobilePushTokens,
    ] = await Promise.all([
      // Strip internal/sensitive fields: there is no password (Google OAuth),
      // and googleId / __v are internal identifiers the user shouldn't receive.
      User.findById(userObjectId).select("-password -googleId -__v").lean(),
      // Exclude the account-number hash/ciphertext — internal derivatives, not
      // user data. last4 stays (it's already what the user sees).
      Account.find(filter).select("-accountNumberHash -accountNumberEnc -__v").lean(),
      Transaction.find(filter).select("-__v").sort({ date: -1 }).lean(),
      Budget.find(filter).select("-__v").lean(),
      Goal.find(filter).select("-__v").lean(),
      Holding.find(filter).select("-__v").lean(),
      Notification.find(filter).select("-__v").sort({ createdAt: -1 }).lean(),
      PushSubscription.find(filter)
        .select("endpoint createdAt lastUsedAt")
        .lean(),
      MobilePushToken.find(filter)
        .select("platform prefs createdAt lastUsedAt")
        .lean(),
    ]);

    // Browser push registrations: keep only which push service and when.
    const webPushDevices = pushSubscriptions.map((s) => ({
      pushService: pushServiceHost(s.endpoint),
      createdAt: s.createdAt,
      lastUsedAt: s.lastUsedAt,
    }));
    const mobilePushDevices = mobilePushTokens.map((t) => ({
      platform: t.platform,
      prefs: t.prefs,
      createdAt: t.createdAt,
      lastUsedAt: t.lastUsedAt,
    }));

    const payload = {
      meta: {
        exportedAt: new Date().toISOString(),
        userId: String(userObjectId),
        schemaVersion: 2,
        source: "Money Nest",
      },
      profile: user,
      accounts,
      transactions,
      budgets,
      goals,
      holdings,
      notifications,
      pushDevices: {
        web: webPushDevices,
        mobile: mobilePushDevices,
      },
      counts: {
        accounts: accounts.length,
        transactions: transactions.length,
        budgets: budgets.length,
        goals: goals.length,
        holdings: holdings.length,
        notifications: notifications.length,
        webPushDevices: webPushDevices.length,
        mobilePushDevices: mobilePushDevices.length,
      },
    };

    const filename = `money-nest-export-${new Date().toISOString().split("T")[0]}.json`;

    return new Response(JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("GET /api/account/export error:", error);
    return Response.json(
      { message: "Failed to export data", type: "error", success: false },
      { status: 500 },
    );
  }
}
