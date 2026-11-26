import { z } from "zod";
import { categoryNames } from "./transaction";
import { hasMaxDecimals, MONEY_DECIMALS, MONEY_MAX } from "@/lib/money";
import { isValidDateString, moneyAmount, OBJECT_ID_RE } from "./common";

// Optional column mapping the client may send to the preview endpoint when the
// bank format is unknown (the user mapped columns manually). Mirrors
// lib/import/types.ts ColumnMapping. Column indexes are bounded to keep a
// crafted payload from probing absurd offsets.
const colIndex = z.number().int().min(0).max(1000);

export const columnMappingSchema = z
  .object({
    headerRow: z.number().int().min(0).max(100000),
    dataStartRow: z.number().int().min(0).max(100000),
    dateCol: colIndex,
    descCol: colIndex,
    debitCol: colIndex.optional(),
    creditCol: colIndex.optional(),
    amountCol: colIndex.optional(),
    balanceCol: colIndex.optional(),
    refCol: colIndex.optional(),
    dateFormat: z.enum(["DMY", "MDY", "YMD"]),
  })
  .refine(
    (m) => m.amountCol != null || m.debitCol != null || m.creditCol != null,
    "Mapping must define an amount column or a debit/credit column",
  );

export type ColumnMappingInput = z.infer<typeof columnMappingSchema>;

// A statement's running/opening/closing balance: signed (overdrawn = negative)
// but bounded and 2dp like every other money value, so the reconciliation
// anchor derived from it can't overflow or carry float noise into the ledger.
const statementBalance = z
  .number()
  .finite()
  .min(-MONEY_MAX, "Balance is too large")
  .max(MONEY_MAX, "Balance is too large")
  .refine(
    (v) => hasMaxDecimals(v, MONEY_DECIMALS),
    `Balance can have at most ${MONEY_DECIMALS} decimal places`,
  );

// One reviewed line sent back from the preview to the commit endpoint. The
// server re-derives the fingerprint from these fields (it never trusts a
// client-supplied hash), so only the economic fields matter here.
const importRowSchema = z.object({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be ISO yyyy-mm-dd")
    .refine(isValidDateString, "Invalid date"),
  description: z.string().min(1).max(200),
  amount: moneyAmount("Amount"),
  type: z.enum(["income", "expense"]),
  category: z.enum(categoryNames),
  // Running balance after the line — optional, only used to disambiguate the
  // fingerprint and to derive the closing balance. Nullable because not every
  // statement carries balances.
  balance: statementBalance.nullable().optional(),
});

// Hard cap on rows per commit (also bounds the reconciliation work below).
export const MAX_IMPORT_ROWS = 10_000;

export const importCommitSchema = z.object({
  accountId: z
    .string()
    .min(1, "Please choose an account to import into")
    .regex(OBJECT_ID_RE, "Please choose a valid account"),
  rows: z
    .array(importRowSchema)
    .min(1, "Nothing to import")
    .max(MAX_IMPORT_ROWS, "Too many rows in a single import (max 10,000)"),
  // Advisory only. The commit route derives the reconciliation target (the
  // statement's closing balance) from the rows' own `balance` fields — it does
  // NOT trust these client scalars. Kept optional so existing clients that send
  // them don't break; safe to omit.
  openingBalance: statementBalance.nullable().optional(),
  closingBalance: statementBalance.nullable().optional(),
});

export type ImportCommitInput = z.infer<typeof importCommitSchema>;
export type ImportRowInput = z.infer<typeof importRowSchema>;
