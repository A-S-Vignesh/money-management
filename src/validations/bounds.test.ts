import { describe, it, expect } from "vitest";
import { createTransactionSchema, updateTransactionSchema } from "@/validations/transaction";
import { createAccountSchema } from "@/validations/account";
import { createBudgetSchema } from "@/validations/budget";
import { createGoalSchema } from "@/validations/goal";
import { sellHoldingSchema } from "@/validations/holding";

// These schemas are the server's outer defence for the money model. The bounds
// (positive + finite + max) stop a client from overflowing a denormalized
// balance to Infinity, and the account-type restriction stops mass-assigning a
// server-only "system"/"goal" account.

// Account references must be real ObjectId hex strings (a malformed id used
// to reach mongoose and 500 on cast).
const ACC_1 = "507f1f77bcf86cd799439011";

const income = (amount: unknown) => ({
  type: "income",
  description: "Salary payment",
  amount,
  date: "2026-01-01",
  category: "Salary",
  toAccountId: ACC_1,
});

describe("transaction amount bounds", () => {
  it("accepts a normal positive amount", () => {
    expect(createTransactionSchema.safeParse(income(100)).success).toBe(true);
  });

  it("accepts exactly the 1e12 cap", () => {
    expect(createTransactionSchema.safeParse(income(1e12)).success).toBe(true);
  });

  it.each([0, -1, Infinity, -Infinity, NaN, 1e13, 1e308])(
    "rejects out-of-bounds amount %p",
    (amount) => {
      expect(createTransactionSchema.safeParse(income(amount)).success).toBe(false);
    },
  );

  it("applies the same bounds on the update schema", () => {
    expect(updateTransactionSchema.safeParse({ amount: 1e308 }).success).toBe(false);
    expect(updateTransactionSchema.safeParse({ amount: 50 }).success).toBe(true);
  });
});

describe("account type mass-assignment guard", () => {
  it.each(["bank", "cash", "credit", "investment", "other"])(
    "allows user-creatable type %s",
    (type) => {
      expect(createAccountSchema.safeParse({ name: "My acct", type }).success).toBe(true);
    },
  );

  it.each(["system", "goal"])("rejects server-only type %s", (type) => {
    expect(createAccountSchema.safeParse({ name: "My acct", type }).success).toBe(false);
  });

  it("rejects a non-finite opening balance", () => {
    expect(
      createAccountSchema.safeParse({ name: "My acct", type: "bank", balance: Infinity })
        .success,
    ).toBe(false);
    expect(
      createAccountSchema.safeParse({ name: "My acct", type: "bank", balance: 1e13 }).success,
    ).toBe(false);
  });
});

describe("budget / goal / holding money bounds", () => {
  it("rejects an unbounded budget allocation", () => {
    const base = { name: "Food", category: "Food", allocated: 1e308, period: "Monthly" };
    expect(createBudgetSchema.safeParse(base).success).toBe(false);
    expect(createBudgetSchema.safeParse({ ...base, allocated: 1000 }).success).toBe(true);
  });

  it("rejects an unbounded goal target", () => {
    const base = {
      name: "Trip",
      target: Infinity,
      category: "Travel",
      deadline: "2026-12-31",
      color: "#6366f1",
    };
    expect(createGoalSchema.safeParse(base).success).toBe(false);
    expect(createGoalSchema.safeParse({ ...base, target: 5000 }).success).toBe(true);
  });

  it("rejects unbounded holding quantity / price", () => {
    const base = { toAccountId: ACC_1, quantity: 1, pricePerUnit: 10 };
    expect(sellHoldingSchema.safeParse({ ...base, quantity: 1e308 }).success).toBe(false);
    expect(sellHoldingSchema.safeParse({ ...base, pricePerUnit: 1e13 }).success).toBe(false);
    expect(sellHoldingSchema.safeParse(base).success).toBe(true);
  });
});
