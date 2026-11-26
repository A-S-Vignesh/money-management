import { describe, it, expect } from "vitest";
import {
  applyBuy,
  applySell,
  hasMaxDecimals,
  isZeroMoney,
  moneyEquals,
  roundedBalanceIncrement,
  roundMoney,
  roundMoneyLenient,
  roundTo,
} from "./money";

// Money is stored as doubles; these helpers are the guard rails that keep
// binary noise out of balances. Each case below is a value that naive
// Math.round(n * 100) / 100 or toFixed() gets wrong, or a boundary the zod
// rules depend on.

describe("roundMoney / roundTo", () => {
  it.each([
    [1.005, 1.01], // 1.005 * 100 === 100.49999999999999
    [2.675, 2.68], // (2.675).toFixed(2) === "2.67"
    [0.1 + 0.2, 0.3],
    [1.2549999999999999, 1.26], // one ulp under a half: noise, not intent
    [10, 10],
    [1e12, 1e12],
    [999999999999.99, 999999999999.99],
  ])("roundMoney(%p) === %p", (input, expected) => {
    expect(roundMoney(input)).toBe(expected);
  });

  it("rounds half away from zero symmetrically for negatives", () => {
    expect(roundMoney(-1.005)).toBe(-1.01);
    expect(roundMoney(-2.675)).toBe(-2.68);
  });

  it("never returns -0", () => {
    expect(Object.is(roundMoney(-0.004), 0)).toBe(true);
    expect(Object.is(roundMoney(-0), 0)).toBe(true);
  });

  it("rounds to other precisions (quantity 6dp, unit price 4dp)", () => {
    expect(roundTo(1.23456789, 6)).toBe(1.234568);
    expect(roundTo(33.33335, 4)).toBe(33.3334);
    expect(roundTo(5 / 3, 4)).toBe(1.6667);
  });

  it.each([NaN, Infinity, -Infinity])("throws on non-finite %p", (n) => {
    expect(() => roundMoney(n)).toThrow(RangeError);
  });
});

describe("hasMaxDecimals", () => {
  it.each([
    [12.34, 2, true],
    [12.3, 2, true],
    [12, 2, true],
    [0.1 + 0.2, 2, true], // binary noise, not a third decimal
    [1e12, 2, true],
    [999999999999.99, 2, true],
    [12.345, 2, false],
    [0.001, 2, false],
    [1.123456, 6, true],
    [1.1234567, 6, false],
    [12.3456, 4, true],
    [12.34567, 4, false],
    [-5.25, 2, true],
    [-5.255, 2, false],
  ])("hasMaxDecimals(%p, %p) === %p", (n, dp, expected) => {
    expect(hasMaxDecimals(n, dp)).toBe(expected);
  });

  it.each([NaN, Infinity, -Infinity])("rejects non-finite %p", (n) => {
    expect(hasMaxDecimals(n, 2)).toBe(false);
  });
});

describe("zero / equality at paisa precision", () => {
  it("treats float residue as zero, a real paisa as non-zero", () => {
    expect(isZeroMoney(1e-13)).toBe(true);
    expect(isZeroMoney(-0.004)).toBe(true);
    expect(isZeroMoney(0.005)).toBe(false);
    expect(isZeroMoney(-0.01)).toBe(false);
  });

  it("moneyEquals ignores binary noise", () => {
    expect(moneyEquals(0.1 + 0.2, 0.3)).toBe(true);
    expect(moneyEquals(100, 100.01)).toBe(false);
  });

  it("read-path helpers don't throw on a legacy non-finite balance", () => {
    expect(isZeroMoney(Infinity)).toBe(false);
    expect(isZeroMoney(NaN)).toBe(false);
    expect(moneyEquals(Infinity, Infinity)).toBe(true);
    expect(roundMoneyLenient(Infinity)).toBe(Infinity);
    expect(roundMoneyLenient(1.005)).toBe(1.01);
  });
});

describe("roundedBalanceIncrement", () => {
  it("builds an atomic pipeline that adds a pre-rounded delta and rounds the result", () => {
    expect(roundedBalanceIncrement(0.1 + 0.2)).toEqual([
      {
        $set: {
          balance: {
            $round: [{ $add: [{ $ifNull: ["$balance", 0] }, 0.3] }, 2],
          },
        },
      },
    ]);
  });

  it("refuses a non-finite delta rather than writing NaN to a balance", () => {
    expect(() => roundedBalanceIncrement(NaN)).toThrow(RangeError);
  });
});

describe("applyBuy — weighted average cost", () => {
  it("averages the new lot into the position", () => {
    // (10 × 100 + 10 × 200) / 20 = 150
    expect(applyBuy({ quantity: 10, avgCostPrice: 100 }, 10, 200)).toEqual({
      quantity: 20,
      avgCostPrice: 150,
      totalCost: 2000,
    });
  });

  it("an empty (or fully sold) position takes the buy price", () => {
    expect(applyBuy({ quantity: 0, avgCostPrice: 0 }, 5, 42.5)).toEqual({
      quantity: 5,
      avgCostPrice: 42.5,
      totalCost: 212.5,
    });
    // A stale avg on a closed position must not leak into the new basis.
    expect(applyBuy({ quantity: 0, avgCostPrice: 999 }, 2, 10).avgCostPrice).toBe(10);
  });

  it("rounds avg cost to 4dp, quantity to 6dp and cash to 2dp", () => {
    // (1 × 1 + 2 × 2) / 3 = 1.666… → 1.6667
    const r = applyBuy({ quantity: 1, avgCostPrice: 1 }, 2, 2);
    expect(r.avgCostPrice).toBe(1.6667);
    // 3 × 33.3333 = 99.9999 → ₹100.00
    expect(applyBuy({ quantity: 0, avgCostPrice: 0 }, 3, 33.3333).totalCost).toBe(100);
    // 0.1 + 0.2 units → exactly 0.3, no dust
    expect(applyBuy({ quantity: 0.1, avgCostPrice: 10 }, 0.2, 10).quantity).toBe(0.3);
  });

  it("two sequential buys compose (what the CAS update guarantees under concurrency)", () => {
    const a = applyBuy({ quantity: 0, avgCostPrice: 0 }, 10, 100);
    const b = applyBuy(a, 10, 200);
    expect(b.quantity).toBe(20);
    expect(b.avgCostPrice).toBe(150);
  });
});

describe("applySell — realized P&L", () => {
  it("realizes (price − avgCost) × qty and keeps the average cost", () => {
    expect(applySell({ quantity: 10, avgCostPrice: 150 }, 4, 200)).toEqual({
      quantity: 6,
      avgCostPrice: 150,
      proceeds: 800,
      realizedDelta: 200,
      closed: false,
    });
  });

  it("records a realized loss as negative", () => {
    const r = applySell({ quantity: 10, avgCostPrice: 150 }, 10, 120);
    expect(r?.realizedDelta).toBe(-300);
    expect(r?.proceeds).toBe(1200);
  });

  it("closes the position when everything is sold", () => {
    const r = applySell({ quantity: 5, avgCostPrice: 10 }, 5, 12);
    expect(r?.quantity).toBe(0);
    expect(r?.closed).toBe(true);
  });

  it("float dust in the stored quantity can't block selling it all", () => {
    const r = applySell({ quantity: 0.1 + 0.2, avgCostPrice: 10 }, 0.3, 10);
    expect(r).not.toBeNull();
    expect(r?.closed).toBe(true);
  });

  it("refuses to sell more than is held", () => {
    expect(applySell({ quantity: 5, avgCostPrice: 10 }, 5.000001, 10)).toBeNull();
  });

  it("rounds P&L and proceeds to 2dp", () => {
    // (10.3333 − 10.1111) × 3 = 0.6666 → 0.67; 3 × 10.3333 = 30.9999 → 31
    const r = applySell({ quantity: 3, avgCostPrice: 10.1111 }, 3, 10.3333);
    expect(r?.realizedDelta).toBe(0.67);
    expect(r?.proceeds).toBe(31);
  });

  it("buy-then-sell-all realizes exactly (sell price − blended cost) × qty", () => {
    const pos = applyBuy(applyBuy({ quantity: 0, avgCostPrice: 0 }, 10, 100), 10, 200);
    const sold = applySell(pos, 20, 180);
    expect(sold?.realizedDelta).toBe(600); // (180 − 150) × 20
    expect(sold?.closed).toBe(true);
  });
});
