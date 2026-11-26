// models/MobileSession.ts
//
// Server-side record of every mobile sign-in. The mobile bearer JWT carries
// this document's id as `sid`; getUserId() accepts a token only while its
// session row exists. That makes mobile tokens revocable:
//   • POST /api/auth/mobile/logout deletes the row for that token,
//   • account deletion deletes every row for the user,
//   • expired rows are reaped by the TTL index.
import mongoose, { Model, Schema, Types } from "mongoose";

export interface IMobileSession {
  _id: string; // random 128-bit id, base64url — also the JWT `sid`
  userId: Types.ObjectId;
  expiresAt: Date;
  lastUsedAt: Date;
  userAgent?: string;
  createdAt: Date;
  updatedAt: Date;
}

const MobileSessionSchema = new Schema<IMobileSession>(
  {
    _id: { type: String, required: true },
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    expiresAt: { type: Date, required: true },
    lastUsedAt: { type: Date, required: true, default: () => new Date() },
    userAgent: { type: String, maxlength: 300 },
  },
  { timestamps: true },
);

// Reap rows the moment their token would have expired anyway.
MobileSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const MobileSession: Model<IMobileSession> =
  mongoose.models.MobileSession ||
  mongoose.model<IMobileSession>("MobileSession", MobileSessionSchema);

export default MobileSession;
