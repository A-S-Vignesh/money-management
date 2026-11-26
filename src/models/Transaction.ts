import mongoose, { Document, Schema, Model } from "mongoose";

export interface ITransaction extends Document {
  userId: mongoose.Types.ObjectId;
  fromAccountId?: mongoose.Types.ObjectId | null;
  toAccountId?: mongoose.Types.ObjectId | null;
  // "opening"    → the initial balance booked when an account is created
  // "adjustment" → a manual correction posted to fix a mistyped/drifted balance
  // Both affect Account.balance (credit toAccountId / debit fromAccountId) but
  // are excluded from income/expense reporting — see /api/reports and the
  // transactions summary, which both match only { income, expense }.
  type: "income" | "expense" | "transfer" | "opening" | "adjustment";
  description: string;
  category: string;
  amount: number;
  date: Date;
  // Optional link to an investment Holding. Set on buy/sell/dividend transactions
  // so reports can roll up activity per holding without recomputing from scratch.
  holdingId?: mongoose.Types.ObjectId | null;
  // ── Bank-statement import provenance ─────────────────────────────────────
  // source       → "manual" (default) or "import"
  // importHash   → deterministic per-row fingerprint (see lib/import/normalize)
  //                used to make re-importing an overlapping statement idempotent.
  //                Backed by a partial-unique index below.
  source?: "manual" | "import";
  importHash?: string;
  createdAt: Date;
  updatedAt: Date;
}

const TransactionSchema: Schema<ITransaction> = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    fromAccountId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Account",
      default: null,
    },
    toAccountId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Account",
      default: null,
    },
    type: {
      type: String,
      enum: ["income", "expense", "transfer", "opening", "adjustment"],
      required: true,
    },
    description: {
      type: String,
      required: true,
    },
    category: {
      type: String,
      required: true,
    },
    amount: {
      type: Number,
      required: true,
    },
    date: {
      type: Date,
      required: true,
    },
    holdingId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Holding",
      default: null,
    },
    source: {
      type: String,
      enum: ["manual", "import"],
      default: "manual",
    },
    importHash: {
      type: String,
    },
  },
  { timestamps: true },
);

// Bug #10 fix: Compound indexes for common query patterns
TransactionSchema.index({ userId: 1, date: -1 });
TransactionSchema.index({ userId: 1, type: 1, date: -1 });
TransactionSchema.index({ userId: 1, category: 1, date: -1 });
// Account-scoped queries: filter-by-account on the Transactions page,
// the recompute aggregation in lib/recomputeBalance.ts, and net-worth derivation.
TransactionSchema.index({ fromAccountId: 1, date: -1 });
TransactionSchema.index({ toAccountId: 1, date: -1 });
// Holding-scoped queries: per-holding activity feeds, P&L rollups.
TransactionSchema.index({ holdingId: 1, date: -1 }, { sparse: true });
// Idempotent imports: the same statement row can never be inserted twice for a
// user. Partial so only imported rows (which carry importHash) are constrained;
// manual transactions are unaffected. This is the DB-level backstop behind the
// app-level dedup in the import commit route.
TransactionSchema.index(
  { userId: 1, importHash: 1 },
  {
    unique: true,
    partialFilterExpression: { importHash: { $exists: true } },
  },
);

const Transaction: Model<ITransaction> =
  mongoose.models.Transaction ||
  mongoose.model<ITransaction>("Transaction", TransactionSchema);

export default Transaction;
