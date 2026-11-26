import { z } from "zod";
import {
  isValidDateString,
  OBJECT_ID_RE,
  objectId,
  quantity,
  unitPrice,
} from "./common";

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

export type HoldingType = (typeof holdingTypes)[number];

export const holdingTypeLabels: Record<HoldingType, string> = {
  stock: "Stock",
  mutual_fund: "Mutual Fund",
  etf: "ETF",
  fd: "Fixed Deposit",
  gold: "Gold",
  ppf: "PPF",
  crypto: "Crypto",
  real_estate: "Real Estate",
  other: "Other",
};

const ymd = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be in YYYY-MM-DD format")
  .refine(isValidDateString, "Please enter a valid date");

// Quantity / unit price follow the shared money rules (validations/common):
//   quantity   → > 0, ≤ 1e9, ≤ 6 decimals (fractional MF units, grams, crypto)
//   unit price → > 0, ≤ 1e9, ≤ 4 decimals (NAVs are quoted to 4dp)
// The cash total (qty × price) is rounded to 2dp server-side.

// ── Create initial holding (also records the first buy as a transaction) ──
// `accountId` is optional: when missing, the API auto-finds or auto-creates
// a default "Brokerage" investment account for the user (Goals-style
// dedicated-account pattern), so a first-time user can add an investment
// without having to create a broker account up front.
export const createHoldingSchema = z.object({
  accountId: objectId("Invalid investment account").optional(),
  fromAccountId: z
    .string()
    .min(1, "Source account (cash) is required")
    .regex(OBJECT_ID_RE, "Invalid source account"),
  name: z.string().min(1, "Name is required").max(120).trim(),
  type: z.enum(holdingTypes),
  symbol: z.string().max(20).trim().optional().nullable(),
  quantity: quantity(),
  pricePerUnit: unitPrice("Price per unit"),
  date: ymd.optional(), // defaults to today on the server
  maturityDate: ymd.optional().nullable(),
  interestRate: z.number().min(0).max(100).optional().nullable(),
  notes: z.string().max(500).trim().optional().nullable(),
});
export type CreateHoldingInput = z.infer<typeof createHoldingSchema>;

// ── Edit non-financial fields only ──
export const updateHoldingSchema = z.object({
  name: z.string().min(1).max(120).trim().optional(),
  symbol: z.string().max(20).trim().optional().nullable(),
  notes: z.string().max(500).trim().optional().nullable(),
  maturityDate: ymd.optional().nullable(),
  interestRate: z.number().min(0).max(100).optional().nullable(),
});
export type UpdateHoldingInput = z.infer<typeof updateHoldingSchema>;

// ── Buy more (adds quantity, recomputes weighted avg cost) ──
export const buyHoldingSchema = z.object({
  fromAccountId: z
    .string()
    .min(1, "Source account (cash) is required")
    .regex(OBJECT_ID_RE, "Invalid source account"),
  quantity: quantity(),
  pricePerUnit: unitPrice("Price per unit"),
  date: ymd.optional(),
});
export type BuyHoldingInput = z.infer<typeof buyHoldingSchema>;

// ── Sell (reduces quantity, computes realized P&L) ──
export const sellHoldingSchema = z.object({
  toAccountId: z
    .string()
    .min(1, "Destination account (cash) is required")
    .regex(OBJECT_ID_RE, "Invalid destination account"),
  quantity: quantity(),
  pricePerUnit: unitPrice("Price per unit"),
  date: ymd.optional(),
});
export type SellHoldingInput = z.infer<typeof sellHoldingSchema>;

// ── Quick price update (no transaction, just refresh current price) ──
// Now > 0 like every other unit price (was ≥ 0): a zero price would make the
// holding's market value vanish from net worth on a typo.
export const updatePriceSchema = z.object({
  currentPrice: unitPrice("Price"),
});
export type UpdatePriceInput = z.infer<typeof updatePriceSchema>;
