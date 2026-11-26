import { z } from "zod";
import { nonNegativeMoney } from "./common";

// Account types enum (every type the model can store).
export const accountTypes = [
  "bank",
  "cash",
  "credit",
  "investment",
  "system",
  "goal",
  "other",
] as const;

// Types a USER is allowed to create / set via the API. "system" (the hidden
// "Deleted Account" bucket, created at signup) and "goal" (created only by the
// goals endpoint, paired with a Goal doc) are server-only — accepting them here
// would let a client mass-assign a permanent, hidden, undeletable account or an
// orphan goal account. The account UI only ever offers these five.
export const userAccountTypes = [
  "bank",
  "cash",
  "credit",
  "investment",
  "other",
] as const;

// Accept any 3/4/6/8-digit hex with leading #. The UI picker constrains
// users to a small palette, but we don't enforce that here — the model is
// happy to store any valid hex.
const hexColor = z
  .string()
  .regex(/^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, "Invalid color")
  .optional();

// Optional bank account number. Accepts digits with optional spaces/dashes
// (normalized server-side before hashing). Never stored in plaintext — the
// server derives last4 + a keyed hash from it (see lib/crypto.ts).
const accountNumber = z
  .string()
  .trim()
  .regex(/^[0-9\s-]{4,34}$/, "Account number must be 4–34 digits")
  .refine(
    (v) => v.replace(/[\s-]/g, "").length >= 4,
    "Account number must have at least 4 digits",
  )
  .optional();

// Schema for creating a new account
export const createAccountSchema = z.object({
  name: z
    .string()
    .min(2, "Account name must be at least 2 characters")
    .max(50, "Account name must be at most 50 characters")
    .trim(),
  type: z.enum(userAccountTypes, {
    message: "Please select a valid account type",
  }),
  // Opening balance: ≥ 0 (stricter than the generic |x| ≤ 1e12 rule), 2dp.
  balance: nonNegativeMoney("Balance").default(0),
  color: hexColor,
  accountNumber,
});

// Schema for updating an account — balance is intentionally excluded.
// Balance is always derived from transactions and must never be edited directly.
export const updateAccountSchema = z.object({
  name: z
    .string()
    .min(2, "Account name must be at least 2 characters")
    .max(50, "Account name must be at most 50 characters")
    .trim()
    .optional(),
  type: z.enum(userAccountTypes, {
    message: "Please select a valid account type",
  }).optional(),
  color: hexColor,
  accountNumber,
});

// Schema for adjusting an account's balance. The caller sends the *target*
// balance they want the account to read; the server books an `adjustment`
// transaction for the difference. This keeps balance derivable while still
// letting users fix a mistyped opening amount or reconcile drift.
export const adjustBalanceSchema = z.object({
  balance: nonNegativeMoney("Balance"),
  note: z
    .string()
    .max(200, "Note must be at most 200 characters")
    .trim()
    .optional(),
});

// TypeScript types inferred from schemas
export type CreateAccountInput = z.infer<typeof createAccountSchema>;
export type UpdateAccountInput = z.infer<typeof updateAccountSchema>;
export type AdjustBalanceInput = z.infer<typeof adjustBalanceSchema>;
