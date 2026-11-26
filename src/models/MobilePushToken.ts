// models/MobilePushToken.ts
//
// One row per Expo push token (i.e. per installed app on a device).
//
// The mobile app registers its token via POST /api/notifications/mobile-token
// after the OS grants notification permission, and removes it on sign-out /
// when the user turns push off. lib/notifications.ts fans each in-app
// notification out to these tokens through the Expo push API.
//
//   token  — unique: a device belongs to exactly one account at a time. When
//            a different user signs in on the same phone, the row is
//            reassigned rather than duplicated, so the previous user's alerts
//            stop landing on a device they no longer use.
//   prefs  — mirrors the app's per-category toggles so the server can skip
//            categories the user muted without a round-trip to the device.
//   lastUsedAt — bumped on every registration and successful send; the TTL
//            index reaps tokens for devices we haven't heard from in 180 days
//            (app uninstalled without a sign-out). DeviceNotRegistered
//            tickets delete rows immediately.
import mongoose, { Model, Schema, Types } from "mongoose";

export const MOBILE_PUSH_PLATFORMS = ["android", "ios"] as const;
export type MobilePushPlatform = (typeof MOBILE_PUSH_PLATFORMS)[number];

export interface MobilePushPrefs {
  budgetAlerts: boolean;
  investUpdates: boolean;
}

export interface IMobilePushToken {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  token: string;
  platform: MobilePushPlatform;
  prefs: MobilePushPrefs;
  lastUsedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const MobilePushTokenSchema = new Schema<IMobilePushToken>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    token: {
      type: String,
      required: true,
      unique: true,
      maxlength: 200,
    },
    platform: {
      type: String,
      enum: MOBILE_PUSH_PLATFORMS,
      required: true,
    },
    prefs: {
      budgetAlerts: { type: Boolean, default: true },
      investUpdates: { type: Boolean, default: false },
    },
    lastUsedAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
  },
  { timestamps: true },
);

MobilePushTokenSchema.index(
  { lastUsedAt: 1 },
  { expireAfterSeconds: 60 * 60 * 24 * 180 },
);

const MobilePushToken: Model<IMobilePushToken> =
  mongoose.models.MobilePushToken ||
  mongoose.model<IMobilePushToken>("MobilePushToken", MobilePushTokenSchema);

export default MobilePushToken;
