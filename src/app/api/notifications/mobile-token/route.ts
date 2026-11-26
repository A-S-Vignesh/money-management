// app/api/notifications/mobile-token/route.ts
//
// Expo push token registration for the mobile app.
//
//   POST   { token, platform: "android" | "ios",
//            prefs: { budgetAlerts, investUpdates } }
//          → 200 { success: true, type: "success" }
//          Upsert by token. If the token was registered to another account
//          (a different user signed in on this phone), it is reassigned to
//          the caller so the previous user's alerts stop arriving here.
//
//   DELETE { token }
//          → 200 { success: true, type: "success" }
//          Idempotent; only removes the caller's own row.
//
// Auth: NextAuth cookie (web) or mobile Bearer JWT, via getUserId().
// lib/notifications.ts delivers to these tokens through the Expo push API.
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/mongodb";
import { getUserId } from "@/lib/mobileAuth";
import MobilePushToken from "@/models/MobilePushToken";
import {
  mobileTokenDeleteSchema,
  mobileTokenRegisterSchema,
  readJson,
  validationError,
} from "../schemas";

const unauthorized = () =>
  Response.json(
    { message: "Unauthorized", type: "error", success: false },
    { status: 401 },
  );

const DEFAULT_PREFS = { budgetAlerts: true, investUpdates: false };

export async function POST(req: Request) {
  try {
    const userId = await getUserId(req);
    if (!userId) return unauthorized();

    const parsed = mobileTokenRegisterSchema.safeParse(await readJson(req));
    if (!parsed.success) return validationError(parsed.error);
    const { token, platform, prefs } = parsed.data;

    await connectToDatabase();

    const set: Record<string, unknown> = {
      userId: new mongoose.Types.ObjectId(userId),
      platform,
      lastUsedAt: new Date(),
    };
    // Prefs are optional on re-registration: keep the stored values unless
    // the app sends new ones (defaults apply only to a brand-new row).
    const update = prefs
      ? { $set: { ...set, prefs } }
      : { $set: set, $setOnInsert: { prefs: DEFAULT_PREFS } };

    try {
      await MobilePushToken.updateOne({ token }, update, {
        upsert: true,
        runValidators: true,
      });
    } catch (error) {
      // Two concurrent first registrations of the same token race on the
      // unique index; the loser just applies its update to the winner's row.
      if ((error as { code?: number })?.code !== 11000) throw error;
      await MobilePushToken.updateOne({ token }, { $set: update.$set });
    }

    return Response.json({
      message: "Push token registered",
      type: "success",
      success: true,
    });
  } catch (error) {
    console.error("POST /api/notifications/mobile-token error:", error);
    return Response.json(
      { message: "Failed to register push token", type: "error", success: false },
      { status: 500 },
    );
  }
}

export async function DELETE(req: Request) {
  try {
    const userId = await getUserId(req);
    if (!userId) return unauthorized();

    const parsed = mobileTokenDeleteSchema.safeParse(await readJson(req));
    if (!parsed.success) return validationError(parsed.error);

    await connectToDatabase();
    await MobilePushToken.deleteOne({
      token: parsed.data.token,
      userId: new mongoose.Types.ObjectId(userId),
    });

    return Response.json({
      message: "Push token removed",
      type: "success",
      success: true,
    });
  } catch (error) {
    console.error("DELETE /api/notifications/mobile-token error:", error);
    return Response.json(
      { message: "Failed to remove push token", type: "error", success: false },
      { status: 500 },
    );
  }
}
