// models/Account.ts
import { Schema, models, model, Document, Model, Types } from "mongoose";

// 1. Define Account interface
// Note: we override Mongoose's `Document._id: ObjectId` to `string` because
// every consumer of this type lives on the JSON side (API responses, lean()
// reads) where ObjectId has already been serialized.
export interface IAccount extends Omit<Document, "_id"> {
  _id: string;
  userId: Types.ObjectId; // reference to User
  name: string;
  balance: number;
  isSystem?: boolean;
  isDeleted?: boolean;
  deletedAt?: Date | null;
  type: "bank" | "cash" | "credit" | "investment" | "system" | "goal" | "other";
  // ── Bank account number (see lib/crypto.ts) ──────────────────────────────
  // We never store the full number in plaintext.
  //   last4 → safe to display ("•••• 4773")
  //   hash  → keyed HMAC, used to auto-match an imported statement to this
  //           account without persisting the number
  //   enc   → optional AES-256-GCM ciphertext, only set when
  //           ACCOUNT_NUMBER_ENC_KEY is configured
  accountNumberLast4?: string;
  accountNumberHash?: string;
  accountNumberEnc?: string | null;
  /** User-chosen card color for the accounts page. One of the brand-tinted
   *  hex strings the mobile/web UI offers (see CARD_COLORS in the picker).
   *  Optional — falls back to a deterministic color picked from accountId. */
  color?: string;
  createdAt: Date;
  updatedAt: Date;
}

// 2. Create Schema
const AccountSchema = new Schema<IAccount>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    name: {
      type: String,
      required: true,
    },
    balance: {
      type: Number,
      required: true,
      default: 0,
    },
    isSystem: {
      type: Boolean,
      default: false,
    },
    isDeleted: {
      type: Boolean,
      default: false,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    type: {
      type: String,
      enum: ["bank", "cash", "credit", "investment", "system", "goal", "other"],
      required: true,
    },
    color: {
      type: String,
      // Validated client-side / by Zod — the model just stores whatever
      // hex the picker emits. Optional; UI falls back when missing.
    },
    accountNumberLast4: { type: String },
    accountNumberHash: { type: String },
    accountNumberEnc: { type: String, default: null },
  },
  {
    timestamps: true,
  },
);

// Never leak the account-number derivatives to a client. This strips them from
// every JSON/object serialization of an Account document (GET list, GET by id,
// POST/PUT responses, etc.) in one place. `accountNumberLast4` is intentionally
// kept — it's the only displayable part. NOTE: .lean() reads bypass these
// transforms, so those query sites must add an explicit `.select()` projection.
const stripSensitive = {
  transform(_doc: unknown, ret: unknown) {
    const r = ret as Record<string, unknown>;
    delete r.accountNumberHash;
    delete r.accountNumberEnc;
    return r;
  },
};
AccountSchema.set("toJSON", stripSensitive);
AccountSchema.set("toObject", stripSensitive);

// Compound indexes for common queries
AccountSchema.index({ userId: 1, type: 1 });
AccountSchema.index({ userId: 1, createdAt: -1 });
AccountSchema.index({ userId: 1, isDeleted: 1 });
// Auto-match an imported statement to an account by hashed number. Partial so
// only accounts that actually have a number are indexed.
AccountSchema.index(
  { userId: 1, accountNumberHash: 1 },
  { partialFilterExpression: { accountNumberHash: { $exists: true } } },
);

// 3. Export model with type safety
const Account: Model<IAccount> =
  models.Account || model<IAccount>("Account", AccountSchema);

export default Account;
