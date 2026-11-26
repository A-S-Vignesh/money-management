// lib/money.ts
//
// Money math in one place. Balances and amounts are stored as IEEE-754
// doubles, so 0.1 + 0.2 === 0.30000000000000004 and a long run of `$inc`s
// slowly walks a balance away from the 2-decimal value the user typed.
// Rather than migrating every reader to Decimal128, we hold the line at the
// edges:
//   • every amount is validated to ≤ 2 decimals on the way in (zod, using
//     hasMaxDecimals below);
//   • every amount the server COMPUTES (qty × price, deltas, recompute) goes
//     through roundMoney() before it's written;
//   • every balance write is an atomic pipeline update that rounds the
//     RESULT server-side ($round), so noise can't accumulate across writes;
//   • comparisons (drift, "is it zero", goal reached) compare rounded values
//     instead of using === on raw floats.
//
// Pure module — no mongoose runtime import — because zod schemas that ship in
// client bundles import the decimal-place helpers from here.

// ── The money rules (mirrored by the client validation copies) ─────────────
export const MONEY_MAX = 1e12;
export const MONEY_DECIMALS = 2;
export const QUANTITY_MAX = 1e9;
export const QUANTITY_DECIMALS = 6;
export const UNIT_PRICE_MAX = 1e9;
export const UNIT_PRICE_DECIMALS = 4;

// Move the decimal point `places` to the right via the number's shortest
// round-trip string. Exact for the decimal the user actually typed, unlike
// `n * 10 ** places` (1.005 * 100 === 100.49999999999999).
function shiftDecimal(n: number, places: number): number {
  const [mantissa, exp = "0"] = String(n).split("e");
  return Number(`${mantissa}e${Number(exp) + places}`);
}

/**
 * Round half away from zero to `decimals` places. EPSILON-safe: values that
 * sit an ulp or two below a half because of binary noise (1.005, 2.675,
 * 0.1 * 3) round the way a human expects. Throws on NaN/±Infinity — a money
 * path must never quietly persist a non-finite number.
 */
export function roundTo(n: number, decimals: number): number {
  if (!Number.isFinite(n)) {
    throw new RangeError(`Cannot round non-finite amount: ${n}`);
  }
  const shifted = shiftDecimal(Math.abs(n), decimals);
  const rounded = shiftDecimal(
    Math.round(shifted * (1 + Number.EPSILON)),
    -decimals,
  );
  const signed = n < 0 ? -rounded : rounded;
  return signed === 0 ? 0 : signed; // normalise -0
}

export const roundMoney = (n: number): number => roundTo(n, MONEY_DECIMALS);
export const roundQuantity = (n: number): number => roundTo(n, QUANTITY_DECIMALS);
export const roundUnitPrice = (n: number): number =>
  roundTo(n, UNIT_PRICE_DECIMALS);

/**
 * True when `n` has at most `decimals` decimal places, tolerating a few ulps
 * of binary noise (0.1 + 0.2 passes as 2dp) but not a genuine extra digit
 * (12.345 fails as 2dp). Used by every zod money/quantity/price rule.
 */
export function hasMaxDecimals(n: number, decimals: number): boolean {
  if (!Number.isFinite(n)) return false;
  const scaled = shiftDecimal(Math.abs(n), decimals);
  const tolerance = Math.min(1e-3, Math.max(1, scaled) * Number.EPSILON * 8);
  return Math.abs(scaled - Math.round(scaled)) <= tolerance;
}

/**
 * roundMoney for READ paths: passes a non-finite value through instead of
 * throwing, so a legacy row (balances could overflow to Infinity before the
 * amount bounds existed) is reported/blocked rather than turning into a 500.
 */
export function roundMoneyLenient(n: number): number {
  return Number.isFinite(n) ? roundMoney(n) : n;
}

/** Equality at paisa precision. */
export function moneyEquals(a: number, b: number): boolean {
  return roundMoneyLenient(a) === roundMoneyLenient(b);
}

/** "Is this balance zero?" without tripping over 1e-13 of float residue. */
export function isZeroMoney(n: number): boolean {
  return Number.isFinite(n) && roundMoney(n) === 0;
}

/**
 * Aggregation-pipeline update that adds `delta` to `balance` and rounds the
 * result to 2dp in the same atomic write. Use with updateOne/findOneAndUpdate
 * (plus `updatePipeline: true` for Mongoose 9 forward-compat) instead of a
 * bare `{ $inc: { balance } }`, which would let float noise accumulate.
 * `$ifNull` keeps a (legacy) missing balance from turning into null.
 */
export function roundedBalanceIncrement(delta: number) {
  const d = roundMoney(delta);
  return [
    {
      $set: {
        balance: {
          $round: [{ $add: [{ $ifNull: ["$balance", 0] }, d] }, MONEY_DECIMALS],
        },
      },
    },
  ];
}

// ── Investment holding math ────────────────────────────────────────────────
// Pure so the buy/sell routes and their tests share one implementation. The
// routes apply the result with a compare-and-set on the position they read,
// so the math below is always computed against the row actually updated.

export interface Position {
  quantity: number;
  avgCostPrice: number;
}

export interface BuyResult extends Position {
  /** Cash debited from the funding account (2dp). */
  totalCost: number;
}

/** Weighted-average cost after buying `qty` more at `price`. */
export function applyBuy(pos: Position, qty: number, price: number): BuyResult {
  const quantity = roundQuantity(pos.quantity + qty);
  // newAvg = (oldQty × oldAvg + buyQty × buyPrice) / (oldQty + buyQty)
  const avgCostPrice =
    quantity > 0
      ? roundUnitPrice((pos.quantity * pos.avgCostPrice + qty * price) / quantity)
      : roundUnitPrice(price);
  return { quantity, avgCostPrice, totalCost: roundMoney(qty * price) };
}

export interface SellResult extends Position {
  /** Cash credited to the destination account (2dp). */
  proceeds: number;
  /** Realized P&L for this sale: (sellPrice − avgCost) × qty (2dp). */
  realizedDelta: number;
  /** Position fully closed (quantity rounds to 0 at 6dp). */
  closed: boolean;
}

/**
 * Sell `qty` at `price` against average cost. Returns null when the position
 * doesn't hold that many units (compared at 6dp so float dust can't block
 * selling "everything"). Average cost is unchanged by a sale.
 */
export function applySell(
  pos: Position,
  qty: number,
  price: number,
): SellResult | null {
  const held = roundQuantity(pos.quantity);
  const selling = roundQuantity(qty);
  if (selling <= 0 || selling > held) return null;
  const quantity = roundQuantity(held - selling);
  return {
    quantity,
    avgCostPrice: pos.avgCostPrice,
    proceeds: roundMoney(selling * price),
    realizedDelta: roundMoney((price - pos.avgCostPrice) * selling),
    closed: quantity === 0,
  };
}
