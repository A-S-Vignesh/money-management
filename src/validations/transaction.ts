import { z } from "zod";
import { roundMoney } from "@/lib/money";
import { dateString, moneyAmount, OBJECT_ID_RE } from "./common";

// Transaction types.
// "opening" / "adjustment" are system-booked (account creation and the
// balance-adjust endpoint) — never created through createTransactionSchema —
// but they must be accepted by the update schema and type filter since they
// are real, editable rows in a user's history.
export const transactionTypes = [
  "income",
  "expense",
  "transfer",
  "opening",
  "adjustment",
] as const;

export type TransactionTypeName = (typeof transactionTypes)[number];

// Category names (matching the app's category list)
export const categoryNames = [
  "Food",
  "Housing",
  "Transport",
  "Lifestyle",
  "Shopping",
  "Learning",
  "Personal",
  "Salary",
  "Transfer",
  "Other",
] as const;

// Transfers and system-booked rows carry a free-text category ("Transfer",
// "Investment Buy", "Balance Adjustment"…). Cap it so a client can't stuff an
// arbitrarily large string into every row it writes.
export const MAX_FREE_CATEGORY_LENGTH = 50;

const freeCategory = z
  .string()
  .trim()
  .min(1, "Category is required")
  .max(
    MAX_FREE_CATEGORY_LENGTH,
    `Category must be at most ${MAX_FREE_CATEGORY_LENGTH} characters`,
  );

// Account references must be real ObjectIds — a malformed id used to reach
// mongoose and surface as a CastError 500.
const accountRef = (requiredMessage: string) =>
  z
    .string()
    .min(1, requiredMessage)
    .regex(OBJECT_ID_RE, "Please select a valid account");

// Base schema for shared fields
const baseTransactionSchema = z.object({
  description: z
    .string()
    .min(2, "Description must be at least 2 characters")
    .max(200, "Description must be at most 200 characters")
    .trim(),
  amount: moneyAmount("Amount"),
  date: dateString(),
});

// Income: requires toAccountId + category
export const incomeTransactionSchema = baseTransactionSchema.extend({
  type: z.literal("income"),
  category: z.enum(categoryNames, {
    message: "Please select a valid category",
  }),
  toAccountId: accountRef("Please select an account"),
  // Accepted for backward compatibility but ignored: income only ever
  // credits toAccountId (see transactionBalanceDeltas).
  fromAccountId: z.string().optional(),
});

// Expense: requires fromAccountId + category
export const expenseTransactionSchema = baseTransactionSchema.extend({
  type: z.literal("expense"),
  category: z.enum(categoryNames, {
    message: "Please select a valid category",
  }),
  fromAccountId: accountRef("Please select an account"),
  // Accepted but ignored (expense only debits fromAccountId).
  toAccountId: z.string().optional(),
});

// Transfer: requires both accounts, category auto-set
export const transferTransactionSchema = baseTransactionSchema.extend({
  type: z.literal("transfer"),
  fromAccountId: accountRef("Please select a source account"),
  toAccountId: accountRef("Please select a destination account"),
  category: freeCategory.default("Transfer"),
});

// Discriminated union for create
export const createTransactionSchema = z.discriminatedUnion("type", [
  incomeTransactionSchema,
  expenseTransactionSchema,
  transferTransactionSchema,
]);

// For update (partial — all fields optional). Cross-field rules that depend
// on the STORED row (category vs. effective type, required account sides)
// are enforced by resolveTransactionEdit() below.
export const updateTransactionSchema = z.object({
  type: z.enum(transactionTypes).optional(),
  description: z
    .string()
    .min(2, "Description must be at least 2 characters")
    .max(200, "Description must be at most 200 characters")
    .trim()
    .optional(),
  amount: moneyAmount("Amount").optional(),
  date: dateString().optional(),
  category: freeCategory.optional(),
  fromAccountId: accountRef("Please select an account").optional(),
  toAccountId: accountRef("Please select an account").optional(),
});

// TypeScript types
export type CreateTransactionInput = z.infer<typeof createTransactionSchema>;
export type UpdateTransactionInput = z.infer<typeof updateTransactionSchema>;

// ── Edit resolution ─────────────────────────────────────────────────────────
// A PUT body is partial (mobile swipe-to-categorize sends only { category }),
// so the row's balance effect must be computed from the FULL effective
// document — stored values with the patch laid over them — never from the
// body alone. This merges the two, validates the result as a whole, and
// returns exactly what to $set.

const SYSTEM_BOOKED = new Set<string>(["opening", "adjustment"]);

export interface StoredTransactionFields {
  type: string;
  amount: number;
  category: string;
  fromAccountId?: unknown;
  toAccountId?: unknown;
}

export interface EffectiveTransaction {
  type: TransactionTypeName;
  amount: number;
  fromAccountId: string | null;
  toAccountId: string | null;
}

export type ResolvedEdit =
  | {
      success: true;
      effective: EffectiveTransaction;
      /** Fields to $set on the row (includes normalized account sides). */
      set: Record<string, unknown>;
    }
  | { success: false; errors: Record<string, string[]> };

const idOrNull = (v: unknown): string | null => (v ? String(v) : null);

export function resolveTransactionEdit(
  stored: StoredTransactionFields,
  patch: UpdateTransactionInput,
): ResolvedEdit {
  const fail = (field: string, message: string): ResolvedEdit => ({
    success: false,
    errors: { [field]: [message] },
  });

  const type = (patch.type ?? stored.type) as TransactionTypeName;
  if (!transactionTypes.includes(type)) {
    return fail("type", "Invalid transaction type");
  }
  // Opening/adjustment rows are booked by the server to make a balance
  // derivable; turning an expense into one (or vice versa) would silently
  // move it in or out of income/expense reporting.
  if (
    type !== stored.type &&
    (SYSTEM_BOOKED.has(type) || SYSTEM_BOOKED.has(stored.type))
  ) {
    return fail("type", "This transaction's type can't be changed");
  }

  let fromAccountId = idOrNull(patch.fromAccountId ?? stored.fromAccountId);
  let toAccountId = idOrNull(patch.toAccountId ?? stored.toAccountId);

  // Keep only the side(s) the effective type actually moves money on, so a
  // type change (income → expense) doesn't leave a stale account attached
  // that would show the row under the wrong account.
  if (type === "income" || type === "opening") fromAccountId = null;
  if (type === "expense") toAccountId = null;

  if ((type === "income" || type === "opening") && !toAccountId) {
    return fail("toAccountId", "Please select an account");
  }
  if (type === "expense" && !fromAccountId) {
    return fail("fromAccountId", "Please select an account");
  }
  if (type === "transfer") {
    if (!fromAccountId) return fail("fromAccountId", "Please select a source account");
    if (!toAccountId) return fail("toAccountId", "Please select a destination account");
    if (fromAccountId === toAccountId) {
      return fail("toAccountId", "From and To accounts must be different for transfers");
    }
  }
  if (type === "adjustment" && !fromAccountId === !toAccountId) {
    return fail("fromAccountId", "An adjustment must move exactly one account");
  }

  // Category: same enum as create for income/expense; free text (already
  // length-capped by the schema) for transfers and system-booked rows. Only
  // checked when the category or type is actually changing, so a legacy row
  // with a retired category name can still have its description fixed.
  const category = patch.category ?? stored.category;
  const categoryTouched = patch.category !== undefined || type !== stored.type;
  if (
    categoryTouched &&
    (type === "income" || type === "expense") &&
    !(categoryNames as readonly string[]).includes(category)
  ) {
    return fail("category", "Please select a valid category");
  }

  // A legacy row may carry a non-finite amount (from before the bounds
  // existed); make the user supply a real one rather than 500ing on it.
  const rawAmount = patch.amount ?? stored.amount;
  if (!Number.isFinite(rawAmount)) {
    return fail("amount", "Please enter a valid amount");
  }
  const amount = roundMoney(rawAmount);

  const set: Record<string, unknown> = {
    type,
    fromAccountId,
    toAccountId,
  };
  if (patch.amount !== undefined) set.amount = amount;
  if (patch.category !== undefined) set.category = patch.category;
  if (patch.description !== undefined) set.description = patch.description;
  if (patch.date !== undefined) set.date = new Date(patch.date);

  return {
    success: true,
    effective: { type, amount, fromAccountId, toAccountId },
    set,
  };
}
