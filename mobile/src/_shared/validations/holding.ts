// Client mirror of ../src/validations/holding.ts (server is authoritative;
// keep in sync). Quantity / unit price follow the shared rules in ./money:
//   quantity   → > 0, ≤ 1e9, ≤ 6 decimals (fractional MF units, grams, crypto)
//   unit price → > 0, ≤ 1e9, ≤ 4 decimals (NAVs are quoted to 4dp)

import { z } from "zod";
import { OBJECT_ID_RE, quantity, unitPrice } from "./money";

export const holdingTypes = [
  "stock",
  "mutual_fund",
  "etf",
  "fd",
  "gold",
  "ppf",
  "crypto",
  "real_estate",
  "other",
] as const;

const ymd = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be in YYYY-MM-DD format");

const cashAccountId = (required: string, invalid: string) =>
  z.string().min(1, required).regex(OBJECT_ID_RE, invalid);

export const createHoldingSchema = z.object({
  accountId: z.string().regex(OBJECT_ID_RE, "Invalid investment account").optional(),
  fromAccountId: cashAccountId("Pick an account to pay from", "Invalid source account"),
  name: z.string().trim().min(1, "Symbol / name is required").max(120, "Name is too long"),
  type: z.enum(holdingTypes),
  symbol: z.string().trim().max(20, "Symbol must be at most 20 characters").optional().nullable(),
  quantity: quantity("Units"),
  pricePerUnit: unitPrice("Price per unit"),
  date: ymd.optional(),
  maturityDate: ymd.optional().nullable(),
  interestRate: z.number().min(0).max(100).optional().nullable(),
  notes: z.string().trim().max(500, "Notes must be at most 500 characters").optional().nullable(),
});

export const updateHoldingSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120, "Name is too long").optional(),
  symbol: z.string().trim().max(20, "Symbol must be at most 20 characters").optional().nullable(),
  notes: z.string().trim().max(500, "Notes must be at most 500 characters").optional().nullable(),
  maturityDate: ymd.optional().nullable(),
  interestRate: z.number().min(0).max(100).optional().nullable(),
});

export const buyHoldingSchema = z.object({
  fromAccountId: cashAccountId("Pick an account to pay from", "Invalid source account"),
  quantity: quantity("Units"),
  pricePerUnit: unitPrice("Price per unit"),
  date: ymd.optional(),
});

export const sellHoldingSchema = z.object({
  toAccountId: cashAccountId("Pick an account to deposit to", "Invalid destination account"),
  quantity: quantity("Units"),
  pricePerUnit: unitPrice("Price per unit"),
  date: ymd.optional(),
});

// Mark-to-market price: same rule as a trade price (> 0 — a zero price would
// silently wipe the holding's market value).
export const updatePriceSchema = z.object({
  currentPrice: unitPrice("Price"),
});

export type CreateHoldingInput = z.infer<typeof createHoldingSchema>;
export type BuyHoldingInput = z.infer<typeof buyHoldingSchema>;
export type SellHoldingInput = z.infer<typeof sellHoldingSchema>;
export type UpdatePriceInput = z.infer<typeof updatePriceSchema>;
export type UpdateHoldingInput = z.infer<typeof updateHoldingSchema>;
