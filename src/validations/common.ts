// validations/common.ts
//
// Field builders shared by the server schemas so every money / quantity /
// price / date / id field enforces the same rules. The client copies in
// shared/src/validations (and the vendored mobile copy) inline equivalents —
// keep the rules in sync with lib/money.ts:
//   money      → finite, > 0, ≤ 1e12, ≤ 2 decimals
//   quantity   → finite, > 0, ≤ 1e9,  ≤ 6 decimals
//   unit price → finite, > 0, ≤ 1e9,  ≤ 4 decimals
import { z } from "zod";
import {
  hasMaxDecimals,
  MONEY_DECIMALS,
  MONEY_MAX,
  QUANTITY_DECIMALS,
  QUANTITY_MAX,
  UNIT_PRICE_DECIMALS,
  UNIT_PRICE_MAX,
} from "@/lib/money";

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

/**
 * A non-negative money amount (account opening / target balance). Kept ≥ 0 —
 * stricter than the generic |x| ≤ 1e12 rule — because the account UI never
 * books a negative opening balance.
 */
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
    .positive(`${label} must be > 0`)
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
    .positive(`${label} must be > 0`)
    .finite(`${label} must be finite`)
    .max(UNIT_PRICE_MAX, `${label} is too large`)
    .refine(
      (v) => hasMaxDecimals(v, UNIT_PRICE_DECIMALS),
      `${label} can have at most ${UNIT_PRICE_DECIMALS} decimal places`,
    );
}

// Sanity window for user-entered dates. Wide enough for any real history /
// deadline; narrow enough that "0001-01-01" or "+275760-09-13" (which parse
// fine) can't skew reports or overflow date math.
const MIN_YEAR = 1900;
const MAX_YEAR = 2100;

/** True when `s` parses to a real calendar date within the sanity window. */
export function isValidDateString(s: string): boolean {
  const t = Date.parse(s);
  if (Number.isNaN(t)) return false;
  const year = new Date(t).getUTCFullYear();
  return year >= MIN_YEAR && year <= MAX_YEAR;
}

/**
 * A required date string (ISO datetime or yyyy-mm-dd). Rejecting junk here
 * turns what used to be a mongoose CastError (500) into a 422.
 */
export function dateString(requiredMessage = "Date is required") {
  return z
    .string()
    .min(1, requiredMessage)
    .refine(isValidDateString, "Please enter a valid date");
}

export const OBJECT_ID_RE = /^[a-f\d]{24}$/i;

/** Mongo ObjectId hex string. A malformed id would otherwise 500 on cast. */
export function isObjectId(v: unknown): v is string {
  return typeof v === "string" && OBJECT_ID_RE.test(v);
}

export function objectId(message = "Invalid id") {
  return z.string().regex(OBJECT_ID_RE, message);
}
