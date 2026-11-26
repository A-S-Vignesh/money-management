import { z } from "zod";

// Client copy of the server's src/validations/transaction.ts (the server is
// the source of truth and re-validates everything). It legitimately lacks the
// server-only pieces: the system-booked "opening"/"adjustment" types, ObjectId
// checks on account ids, and the stored-row-aware edit resolution.

export const transactionTypes = ["income", "expense", "transfer"] as const;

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

// ── Money / date rules (mirror src/lib/money.ts + src/validations/common.ts)
// Money: finite, > 0, ≤ 1e12, at most 2 decimal places.

function shiftDecimal(n: number, places: number): number {
  const [mantissa, exp = "0"] = String(n).split("e");
  return Number(`${mantissa}e${Number(exp) + places}`);
}

// ≤ `decimals` places, tolerating binary noise (0.1 + 0.2) but not a real
// extra digit (12.345 fails at 2dp).
function hasMaxDecimals(n: number, decimals: number): boolean {
  if (!Number.isFinite(n)) return false;
  const scaled = shiftDecimal(Math.abs(n), decimals);
  const tolerance = Math.min(1e-3, Math.max(1, scaled) * Number.EPSILON * 8);
  return Math.abs(scaled - Math.round(scaled)) <= tolerance;
}

function isValidDateString(s: string): boolean {
  const t = Date.parse(s);
  if (Number.isNaN(t)) return false;
  const year = new Date(t).getUTCFullYear();
  return year >= 1900 && year <= 2100;
}

const amount = z
  .number({ message: "Amount must be a number" })
  .positive("Amount must be greater than zero")
  .finite("Amount must be a finite number")
  .max(1e12, "Amount is too large")
  .refine((v) => hasMaxDecimals(v, 2), "Amount can have at most 2 decimal places");

const date = z
  .string()
  .min(1, "Date is required")
  .refine(isValidDateString, "Please enter a valid date");

// Transfers carry a free-text category; capped like the server's.
const freeCategory = z
  .string()
  .trim()
  .min(1, "Category is required")
  .max(50, "Category must be at most 50 characters");

const baseTransactionSchema = z.object({
  description: z
    .string()
    .min(2, "Description must be at least 2 characters")
    .max(200, "Description must be at most 200 characters")
    .trim(),
  amount,
  date,
});

export const incomeTransactionSchema = baseTransactionSchema.extend({
  type: z.literal("income"),
  category: z.enum(categoryNames, {
    message: "Please select a valid category",
  }),
  toAccountId: z.string().min(1, "Please select an account"),
  fromAccountId: z.string().optional(),
});

export const expenseTransactionSchema = baseTransactionSchema.extend({
  type: z.literal("expense"),
  category: z.enum(categoryNames, {
    message: "Please select a valid category",
  }),
  fromAccountId: z.string().min(1, "Please select an account"),
  toAccountId: z.string().optional(),
});

export const transferTransactionSchema = baseTransactionSchema.extend({
  type: z.literal("transfer"),
  fromAccountId: z.string().min(1, "Please select a source account"),
  toAccountId: z.string().min(1, "Please select a destination account"),
  category: freeCategory.default("Transfer"),
});

export const createTransactionSchema = z.discriminatedUnion("type", [
  incomeTransactionSchema,
  expenseTransactionSchema,
  transferTransactionSchema,
]);

export const updateTransactionSchema = z.object({
  type: z.enum(transactionTypes).optional(),
  description: z
    .string()
    .min(2, "Description must be at least 2 characters")
    .max(200, "Description must be at most 200 characters")
    .trim()
    .optional(),
  amount: amount.optional(),
  date: date.optional(),
  category: freeCategory.optional(),
  fromAccountId: z.string().optional(),
  toAccountId: z.string().optional(),
});

export type TransactionType = (typeof transactionTypes)[number];
export type CategoryName = (typeof categoryNames)[number];
export type CreateTransactionInput = z.infer<typeof createTransactionSchema>;
export type UpdateTransactionInput = z.infer<typeof updateTransactionSchema>;
