// Client mirror of ../src/validations/account.ts (server is authoritative;
// keep in sync). Money fields use the shared money rules in ./money.

import { z } from "zod";
import { nonNegativeMoney } from "./money";

// Types a USER may create / set. "system" and "goal" accounts are
// server-managed and rejected by the API.
export const userAccountTypes = [
  "bank",
  "cash",
  "credit",
  "investment",
  "other",
] as const;

const hexColor = z
  .string()
  .regex(/^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, "Invalid color")
  .optional();

// Optional bank account number: digits with optional spaces/dashes. The
// server stores only last4 + a keyed hash.
const accountNumber = z
  .string()
  .trim()
  .regex(/^[0-9\s-]{4,34}$/, "Account number must be 4–34 digits")
  .refine(
    (v) => v.replace(/[\s-]/g, "").length >= 4,
    "Account number must have at least 4 digits",
  )
  .optional();

const accountName = z
  .string()
  .trim()
  .min(2, "Account name must be at least 2 characters")
  .max(50, "Account name must be at most 50 characters");

export const createAccountSchema = z.object({
  name: accountName,
  type: z.enum(userAccountTypes, {
    message: "Please select a valid account type",
  }),
  balance: nonNegativeMoney("Balance").default(0),
  color: hexColor,
  accountNumber,
});

// Balance is intentionally excluded — it's derived from transactions; use
// adjustBalanceSchema to book a correction.
export const updateAccountSchema = z.object({
  name: accountName.optional(),
  type: z
    .enum(userAccountTypes, { message: "Please select a valid account type" })
    .optional(),
  color: hexColor,
  accountNumber,
});

export const adjustBalanceSchema = z.object({
  balance: nonNegativeMoney("Balance"),
  note: z.string().trim().max(200, "Note must be at most 200 characters").optional(),
});

export type CreateAccountInput = z.infer<typeof createAccountSchema>;
export type UpdateAccountInput = z.infer<typeof updateAccountSchema>;
export type AdjustBalanceInput = z.infer<typeof adjustBalanceSchema>;
