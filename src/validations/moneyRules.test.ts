import { describe, it, expect } from "vitest";
import {
  createTransactionSchema,
  resolveTransactionEdit,
  updateTransactionSchema,
  type UpdateTransactionInput,
} from "@/validations/transaction";
import { createAccountSchema, adjustBalanceSchema } from "@/validations/account";
import { createBudgetSchema, updateBudgetSchema } from "@/validations/budget";
import {
  createGoalSchema,
  goalCategories,
  isDeadlineAcceptable,
} from "@/validations/goal";
import {
  buyHoldingSchema,
  createHoldingSchema,
  sellHoldingSchema,
  updatePriceSchema,
} from "@/validations/holding";
import { importCommitSchema } from "@/validations/import";
import { editBalanceDeltas } from "@/lib/recomputeBalance";
// Client copies — must accept/reject money exactly like the server.
import * as sharedTx from "../../shared/src/validations/transaction";
import * as sharedBudget from "../../shared/src/validations/budget";
import * as sharedGoal from "../../shared/src/validations/goal";

const A = "507f1f77bcf86cd799439011";
const B = "507f1f77bcf86cd799439012";

const expense = (amount: unknown, extra: Record<string, unknown> = {}) => ({
  type: "expense",
  description: "Groceries",
  amount,
  date: "2026-01-15",
  category: "Food",
  fromAccountId: A,
  ...extra,
});

const ok = (r: { success: boolean }) => r.success;

// ── Money: finite, > 0, ≤ 1e12, ≤ 2 decimals ──────────────────────────────

describe("money amounts (2dp)", () => {
  it.each([100, 10.5, 10.55, 0.01, 0.1 + 0.2, 1e12])("accepts %p", (amount) => {
    expect(ok(createTransactionSchema.safeParse(expense(amount)))).toBe(true);
  });

  it.each([10.555, 0.001, 0, -1, 1e12 + 0.01, Infinity, NaN])(
    "rejects %p",
    (amount) => {
      expect(ok(createTransactionSchema.safeParse(expense(amount)))).toBe(false);
    },
  );

  it("applies to updates, budgets, goals and import rows too", () => {
    expect(ok(updateTransactionSchema.safeParse({ amount: 1.234 }))).toBe(false);
    expect(
      ok(
        createBudgetSchema.safeParse({
          name: "Food",
          category: "Food",
          allocated: 99.999,
          period: "Monthly",
        }),
      ),
    ).toBe(false);
    expect(
      ok(
        createGoalSchema.safeParse({
          name: "Trip",
          target: 5000.005,
          category: "Travel",
          deadline: "2030-01-01",
          color: "#6366f1",
        }),
      ),
    ).toBe(false);
    const row = {
      date: "2026-01-01",
      description: "UPI",
      amount: 12.345,
      type: "expense",
      category: "Food",
    };
    expect(ok(importCommitSchema.safeParse({ accountId: A, rows: [row] }))).toBe(false);
    expect(
      ok(importCommitSchema.safeParse({ accountId: A, rows: [{ ...row, amount: 12.34 }] })),
    ).toBe(true);
  });

  it("account opening/target balance stays ≥ 0 (stricter rule) and 2dp", () => {
    const acct = (balance: number) => ({ name: "Bank", type: "bank", balance });
    expect(ok(createAccountSchema.safeParse(acct(1500.25)))).toBe(true);
    expect(ok(createAccountSchema.safeParse(acct(1500.255)))).toBe(false);
    expect(ok(createAccountSchema.safeParse(acct(-1)))).toBe(false);
    expect(ok(adjustBalanceSchema.safeParse({ balance: 0 }))).toBe(true);
    expect(ok(adjustBalanceSchema.safeParse({ balance: 10.001 }))).toBe(false);
  });
});

// ── Holdings: quantity 6dp ≤ 1e9, unit price 4dp ≤ 1e9 ────────────────────

describe("holding quantity (6dp) and unit price (4dp)", () => {
  const buy = (quantity: number, pricePerUnit: number) =>
    buyHoldingSchema.safeParse({ fromAccountId: A, quantity, pricePerUnit });

  it("accepts fractional units and NAV-style prices", () => {
    expect(ok(buy(1.123456, 12.3456))).toBe(true);
    expect(ok(buy(1e9, 1e9))).toBe(true);
  });

  it("rejects a 7th quantity decimal / 5th price decimal", () => {
    expect(ok(buy(1.1234567, 10))).toBe(false);
    expect(ok(buy(1, 12.34567))).toBe(false);
  });

  it("caps both at 1e9", () => {
    expect(ok(buy(1e9 + 1, 10))).toBe(false);
    expect(ok(buy(1, 1e9 + 1))).toBe(false);
  });

  it("applies to create, sell and price refresh (price must now be > 0)", () => {
    expect(
      ok(
        createHoldingSchema.safeParse({
          fromAccountId: A,
          name: "NIFTY ETF",
          type: "etf",
          quantity: 0.0000001,
          pricePerUnit: 10,
        }),
      ),
    ).toBe(false);
    expect(
      ok(sellHoldingSchema.safeParse({ toAccountId: A, quantity: 2, pricePerUnit: 1.00001 })),
    ).toBe(false);
    expect(ok(updatePriceSchema.safeParse({ currentPrice: 0 }))).toBe(false);
    expect(ok(updatePriceSchema.safeParse({ currentPrice: 101.2345 }))).toBe(true);
  });
});

// ── Dates / ids / free-text caps (turn former 500s into 422s) ─────────────

describe("dates, ids and category caps", () => {
  it.each(["not-a-date", "2026-13-45", "0001-01-01", ""])(
    "rejects transaction date %p",
    (date) => {
      expect(ok(createTransactionSchema.safeParse(expense(10, { date })))).toBe(false);
    },
  );

  it("accepts ISO datetimes and plain dates", () => {
    expect(ok(createTransactionSchema.safeParse(expense(10, { date: "2026-01-15" })))).toBe(true);
    expect(
      ok(createTransactionSchema.safeParse(expense(10, { date: "2026-01-15T10:30:00.000Z" }))),
    ).toBe(true);
  });

  it("rejects malformed account ids", () => {
    expect(ok(createTransactionSchema.safeParse(expense(10, { fromAccountId: "acc1" })))).toBe(
      false,
    );
    expect(ok(updateTransactionSchema.safeParse({ toAccountId: "" }))).toBe(false);
  });

  it("caps a transfer's free-text category", () => {
    const transfer = (category: string) => ({
      type: "transfer",
      description: "Move",
      amount: 10,
      date: "2026-01-15",
      fromAccountId: A,
      toAccountId: B,
      category,
    });
    expect(ok(createTransactionSchema.safeParse(transfer("Transfer")))).toBe(true);
    expect(ok(createTransactionSchema.safeParse(transfer("x".repeat(51))))).toBe(false);
    expect(ok(updateTransactionSchema.safeParse({ category: "x".repeat(51) }))).toBe(false);
  });

  it("rejects junk budget dates", () => {
    expect(ok(updateBudgetSchema.safeParse({ startDate: "yesterday-ish" }))).toBe(false);
    expect(ok(updateBudgetSchema.safeParse({ startDate: "2026-10-01" }))).toBe(true);
  });
});

// ── Goal deadline ─────────────────────────────────────────────────────────

describe("isDeadlineAcceptable", () => {
  const now = new Date("2026-10-16T18:00:00.000Z");

  it("accepts today and future dates", () => {
    expect(isDeadlineAcceptable(new Date("2026-10-16"), now)).toBe(true);
    expect(isDeadlineAcceptable(new Date("2027-01-01"), now)).toBe(true);
  });

  it("allows one day of slack for users west of UTC", () => {
    // 05:00 UTC on the 17th is still the 16th in the Americas.
    const earlyUtc = new Date("2026-10-17T05:00:00.000Z");
    expect(isDeadlineAcceptable(new Date("2026-10-16"), earlyUtc)).toBe(true);
  });

  it("rejects clearly past deadlines", () => {
    expect(isDeadlineAcceptable(new Date("2026-10-01"), now)).toBe(false);
  });
});

// ── PUT /transactions/[id] edit resolution ────────────────────────────────

describe("resolveTransactionEdit", () => {
  const stored = {
    type: "expense",
    amount: 100,
    category: "Food",
    fromAccountId: A,
    toAccountId: null,
  };
  const resolve = (patch: UpdateTransactionInput, base: typeof stored = stored) =>
    resolveTransactionEdit(base, updateTransactionSchema.parse(patch));

  it("a category-only swipe keeps the money fields (no balance writes)", () => {
    const r = resolve({ category: "Shopping" });
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.effective).toEqual({
      type: "expense",
      amount: 100,
      fromAccountId: A,
      toAccountId: null,
    });
    expect(r.set.category).toBe("Shopping");
    expect(r.set.amount).toBeUndefined();
    expect(editBalanceDeltas(stored, r.effective)).toEqual([]);
  });

  it("validates the category against the enum like create does", () => {
    const r = resolve({ category: "Investment Buy" });
    expect(r.success).toBe(false);
  });

  it("keeps a legacy category editable when only the description changes", () => {
    const legacy = { ...stored, category: "Groceries (old list)" };
    expect(resolve({ description: "Weekly shop" }, legacy).success).toBe(true);
    expect(resolve({ category: "Groceries (old list)" }, legacy).success).toBe(false);
  });

  it("income → expense needs the debit side and drops the stale credit side", () => {
    const income = { ...stored, type: "income", fromAccountId: null, toAccountId: A } as unknown as typeof stored;
    expect(resolve({ type: "expense" }, income).success).toBe(false);
    const r = resolve({ type: "expense", fromAccountId: B }, income);
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.effective).toEqual({
      type: "expense",
      amount: 100,
      fromAccountId: B,
      toAccountId: null,
    });
  });

  it("rejects a transfer to the same account", () => {
    const r = resolve({ type: "transfer", toAccountId: A, category: "Transfer" });
    expect(r.success).toBe(false);
  });

  it("won't convert to/from the system-booked opening/adjustment types", () => {
    expect(resolve({ type: "adjustment" }).success).toBe(false);
    const opening = { ...stored, type: "opening", fromAccountId: null, toAccountId: A, category: "Opening Balance" } as unknown as typeof stored;
    expect(resolve({ type: "income" }, opening).success).toBe(false);
    expect(resolve({ amount: 250 }, opening).success).toBe(true);
  });

  it("rounds the effective amount and converts the date", () => {
    const r = resolve({ amount: 0.1 + 0.2, date: "2026-02-01" });
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.effective.amount).toBe(0.3);
    expect(r.set.date).toEqual(new Date("2026-02-01"));
  });
});

// ── Client copies stay in lockstep with the server on money ───────────────

describe("shared/mobile validation copies match the server money rules", () => {
  const amounts = [100, 0.3, 0.1 + 0.2, 10.555, 0.001, 1e12, 1e12 + 0.01, 0, -1, NaN];

  it.each(amounts)("transaction amount %p", (amount) => {
    expect(ok(sharedTx.createTransactionSchema.safeParse(expense(amount)))).toBe(
      ok(createTransactionSchema.safeParse(expense(amount))),
    );
  });

  it.each(amounts)("budget allocation %p", (allocated) => {
    const b = { name: "Food", category: "Food", allocated, period: "Monthly" };
    expect(ok(sharedBudget.createBudgetSchema.safeParse(b))).toBe(
      ok(createBudgetSchema.safeParse(b)),
    );
  });

  it.each(amounts)("goal target %p", (target) => {
    const g = {
      name: "Trip",
      target,
      category: "Travel",
      deadline: "2030-01-01",
      color: "#6366f1",
    };
    expect(ok(sharedGoal.createGoalSchema.safeParse(g))).toBe(
      ok(createGoalSchema.safeParse(g)),
    );
  });

  it("goal categories match (the copy used to list names the API rejects)", () => {
    expect([...sharedGoal.goalCategories]).toEqual([...goalCategories]);
  });
});
