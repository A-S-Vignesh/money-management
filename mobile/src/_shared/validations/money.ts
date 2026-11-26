// Client mirror of the server's money rules (../src/lib/money.ts and
// ../src/validations/common.ts). The server enforces these; the app checks
// them first so users get a field error instead of a rejected request.
// Keep in sync with the server:
//   money      → finite, > 0, ≤ 1e12, ≤ 2 decimals
//   quantity   → finite, > 0, ≤ 1e9,  ≤ 6 decimals
//   unit price → finite, > 0, ≤ 1e9,  ≤ 4 decimals

import { z } from "zod";

export const MONEY_MAX = 1e12;
export const MONEY_DECIMALS = 2;
export const QUANTITY_MAX = 1e9;
export const QUANTITY_DECIMALS = 6;
export const UNIT_PRICE_MAX = 1e9;
export const UNIT_PRICE_DECIMALS = 4;

// Move the decimal point via the number's shortest round-trip string — exact
// for what the user typed, unlike `n * 10 ** places` (1.005 * 100 is
// 100.49999999999999).
function shiftDecimal(n: number, places: number): number {
  const [mantissa, exp = "0"] = String(n).split("e");
  return Number(`${mantissa}e${Number(exp) + places}`);
}

/** True when `n` has at most `decimals` decimal places (tolerates a few ulps
 *  of binary noise, rejects a genuine extra digit). Same as the server. */
export function hasMaxDecimals(n: number, decimals: number): boolean {
  if (!Number.isFinite(n)) return false;
  const scaled = shiftDecimal(Math.abs(n), decimals);
  const tolerance = Math.min(1e-3, Math.max(1, scaled) * Number.EPSILON * 8);
  return Math.abs(scaled - Math.round(scaled)) <= tolerance;
}

/** A positive money amount (transaction amount, budget, goal target). */
export function moneyAmount(label: string) {
  return z
    .number({ message: `${label} must be a number` })
    .positive(`${label} must be greater than zero`)
    .finite(`${label} must be a finite number`)
    .max(MONEY_MAX, `${label} is too large`)
    .refine(
      (v) => hasMaxDecimals(v, MONEY_DECIMALS),
      `${label} can have at most ${MONEY_DECIMALS} decimal places`,
    );
}

/** A non-negative money amount (account opening / target balance). */
export function nonNegativeMoney(label: string) {
  return z
    .number({ message: `${label} must be a number` })
    .min(0, `${label} cannot be negative`)
    .finite(`${label} must be a finite number`)
    .max(MONEY_MAX, `${label} is too large`)
    .refine(
      (v) => hasMaxDecimals(v, MONEY_DECIMALS),
      `${label} can have at most ${MONEY_DECIMALS} decimal places`,
    );
}

/** Holding quantity (shares, units, grams…). */
export function quantity(label = "Quantity") {
  return z
    .number({ message: `${label} must be a number` })
    .positive(`${label} must be greater than zero`)
    .finite(`${label} must be finite`)
    .max(QUANTITY_MAX, `${label} is too large`)
    .refine(
      (v) => hasMaxDecimals(v, QUANTITY_DECIMALS),
      `${label} can have at most ${QUANTITY_DECIMALS} decimal places`,
    );
}

/** Per-unit price of a holding. */
export function unitPrice(label = "Price") {
  return z
    .number({ message: `${label} must be a number` })
    .positive(`${label} must be greater than zero`)
    .finite(`${label} must be finite`)
    .max(UNIT_PRICE_MAX, `${label} is too large`)
    .refine(
      (v) => hasMaxDecimals(v, UNIT_PRICE_DECIMALS),
      `${label} can have at most ${UNIT_PRICE_DECIMALS} decimal places`,
    );
}

export const OBJECT_ID_RE = /^[a-f\d]{24}$/i;
