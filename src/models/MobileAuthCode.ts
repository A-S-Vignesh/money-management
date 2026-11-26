// models/MobileAuthCode.ts
//
// Single-use authorization code for the mobile OAuth relay (PKCE).
//
// The OAuth callback no longer puts a bearer token in the custom-scheme deep
// link (any installed app can register `moneynest://` and receive it).
// Instead it stores one of these rows and deep-links a short-lived random
// code. The app redeems it at POST /api/auth/mobile/exchange together with
// the PKCE `code_verifier` that never left the device — so an app that
// intercepts the deep link holds a code it cannot redeem.
//
// Only the SHA-256 of the code is stored; the row is deleted atomically on
// redemption (findOneAndDelete) and reaped by TTL if never redeemed.
import mongoose, { Model, Schema, Types } from "mongoose";

export interface IMobileAuthCode {
  codeHash: string; // sha256(code), base64url
  codeChallenge: string; // PKCE S256 challenge sent to /start
  userId: Types.ObjectId;
  expiresAt: Date;
  createdAt: Date;
}

const MobileAuthCodeSchema = new Schema<IMobileAuthCode>({
  codeHash: { type: String, required: true, unique: true },
  codeChallenge: { type: String, required: true },
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  expiresAt: { type: Date, required: true },
  createdAt: { type: Date, default: () => new Date() },
});

MobileAuthCodeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
MobileAuthCodeSchema.index({ userId: 1 });

const MobileAuthCode: Model<IMobileAuthCode> =
  mongoose.models.MobileAuthCode ||
  mongoose.model<IMobileAuthCode>("MobileAuthCode", MobileAuthCodeSchema);

export default MobileAuthCode;
