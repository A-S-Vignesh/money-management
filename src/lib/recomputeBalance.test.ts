import { describe, it, expect } from "vitest";
import {
  checkAccountDeletable,
  deletionBalanceDeltas,
  deriveBalanceFromLedger,
  editBalanceDeltas,
  netBalanceDeltas,
  reverseBalanceDeltas,
  transactionBalanceDeltas,
  type BalanceDelta,
  type LedgerEntry,
} from "./recomputeBalance";

// transactionBalanceDeltas is the single source of truth for how a transaction
// moves money — used by the create/update/delete transaction routes to apply
// AND reverse balances. These tests pin the exact conventions so a regression
// in the money math is caught before it corrupts a balance.

describe("transactionBalanceDeltas", () => {
  it("income credits toAccountId", () => {
    expect(
      transactionBalanceDeltas({ type: "income", amount: 100, toAccountId: "A" }),
    ).toEqual([{ accountId: "A", delta: 100 }]);
  });

  it("opening credits toAccountId (same as income)", () => {
    expect(
      transactionBalanceDeltas({ type: "opening", amount: 250, toAccountId: "A" }),
    ).toEqual([{ accountId: "A", delta: 250 }]);
  });

  it("expense debits fromAccountId", () => {
    expect(
      transactionBalanceDeltas({ type: "expense", amount: 40, fromAccountId: "A" }),
    ).toEqual([{ accountId: "A", delta: -40 }]);
  });

  it("transfer debits from and credits to", () => {
    expect(
      transactionBalanceDeltas({
        type: "transfer",
        amount: 75,
        fromAccountId: "A",
        toAccountId: "B",
      }),
    ).toEqual([
      { accountId: "A", delta: -75 },
      { accountId: "B", delta: 75 },
    ]);
  });

  it("adjustment credits when toAccountId is set", () => {
    expect(
      transactionBalanceDeltas({ type: "adjustment", amount: 10, toAccountId: "A" }),
    ).toEqual([{ accountId: "A", delta: 10 }]);
  });

  it("adjustment debits when fromAccountId is set", () => {
    expect(
      transactionBalanceDeltas({ type: "adjustment", amount: 10, fromAccountId: "A" }),
    ).toEqual([{ accountId: "A", delta: -10 }]);
  });

  it("a reversed delta exactly cancels the forward delta (edit/delete correctness)", () => {
    const forward = transactionBalanceDeltas({
      type: "transfer",
      amount: 75,
      fromAccountId: "A",
      toAccountId: "B",
    });
    // Reversing = applying the negatives; net must be zero per account.
    const net = new Map<string, number>();
    for (const d of forward) net.set(d.accountId, (net.get(d.accountId) ?? 0) + d.delta);
    for (const d of forward) net.set(d.accountId, (net.get(d.accountId) ?? 0) - d.delta);
    expect([...net.values()].every((v) => v === 0)).toBe(true);
  });

  it("skips missing account ids", () => {
    expect(transactionBalanceDeltas({ type: "income", amount: 100 })).toEqual([]);
    expect(
      transactionBalanceDeltas({ type: "transfer", amount: 100, fromAccountId: "A" }),
    ).toEqual([{ accountId: "A", delta: -100 }]);
  });

  it("returns nothing for an unknown type", () => {
    expect(
      transactionBalanceDeltas({ type: "mystery", amount: 100, toAccountId: "A" }),
    ).toEqual([]);
  });

  it("coerces a non-finite amount to 0 (never applies Infinity/NaN)", () => {
    expect(
      transactionBalanceDeltas({ type: "income", amount: Infinity, toAccountId: "A" }),
    ).toEqual([{ accountId: "A", delta: 0 }]);
    expect(
      transactionBalanceDeltas({ type: "income", amount: NaN, toAccountId: "A" }),
    ).toEqual([{ accountId: "A", delta: 0 }]);
  });

  it("stringifies ObjectId-like account ids", () => {
    const oid = { toString: () => "507f1f77bcf86cd799439011" };
    expect(
      transactionBalanceDeltas({ type: "income", amount: 5, toAccountId: oid }),
    ).toEqual([{ accountId: "507f1f77bcf86cd799439011", delta: 5 }]);
  });
});

// ── Delta netting / reversal (create · edit · delete) ─────────────────────

describe("netBalanceDeltas", () => {
  it("collapses per account, rounds to 2dp and drops zero nets", () => {
    expect(
      netBalanceDeltas([
        { accountId: "A", delta: 0.1 },
        { accountId: "B", delta: 5 },
        { accountId: "A", delta: 0.2 },
        { accountId: "B", delta: -5 },
      ]),
    ).toEqual([{ accountId: "A", delta: 0.3 }]);
  });
});

describe("deletionBalanceDeltas", () => {
  it("exactly undoes a transfer", () => {
    expect(
      deletionBalanceDeltas({
        type: "transfer",
        amount: 75,
        fromAccountId: "A",
        toAccountId: "B",
      }),
    ).toEqual([
      { accountId: "A", delta: 75 },
      { accountId: "B", delta: -75 },
    ]);
  });

  it("undoes an expense / income on the single account it touched", () => {
    expect(
      deletionBalanceDeltas({ type: "expense", amount: 40, fromAccountId: "A" }),
    ).toEqual([{ accountId: "A", delta: 40 }]);
    expect(
      deletionBalanceDeltas({ type: "income", amount: 40, toAccountId: "A" }),
    ).toEqual([{ accountId: "A", delta: -40 }]);
  });

  it("reverseBalanceDeltas never produces -0", () => {
    const [d] = reverseBalanceDeltas([{ accountId: "A", delta: 0 }]);
    expect(Object.is(d.delta, 0)).toBe(true);
  });
});

describe("editBalanceDeltas", () => {
  const expense = (amount: number, from = "A"): LedgerEntry => ({
    type: "expense",
    amount,
    fromAccountId: from,
  });

  it("a category-only edit (same money fields) writes no balances", () => {
    expect(editBalanceDeltas(expense(100), expense(100))).toEqual([]);
  });

  it("an amount change writes only the difference", () => {
    expect(editBalanceDeltas(expense(100), expense(150))).toEqual([
      { accountId: "A", delta: -50 },
    ]);
  });

  it("moving an expense to another account refunds the old one", () => {
    expect(editBalanceDeltas(expense(100, "A"), expense(100, "B"))).toEqual([
      { accountId: "A", delta: 100 },
      { accountId: "B", delta: -100 },
    ]);
  });

  it("re-pointing a transfer's destination leaves the source untouched", () => {
    expect(
      editBalanceDeltas(
        { type: "transfer", amount: 100, fromAccountId: "A", toAccountId: "B" },
        { type: "transfer", amount: 100, fromAccountId: "A", toAccountId: "C" },
      ),
    ).toEqual([
      { accountId: "B", delta: -100 },
      { accountId: "C", delta: 100 },
    ]);
  });

  it("income → expense on the same account swings it by twice the amount", () => {
    expect(
      editBalanceDeltas(
        { type: "income", amount: 100, toAccountId: "A" },
        { type: "expense", amount: 100, fromAccountId: "A" },
      ),
    ).toEqual([{ accountId: "A", delta: -200 }]);
  });
});

// ── Cache invariant: balance === derive(ledger) ───────────────────────────
//
// Simulates what the routes do: every write applies its netted deltas to a
// cached balance map (applyBalanceDeltas), and the ledger is the list of
// transaction rows. deriveBalanceFromLedger mirrors deriveAccountBalance().

type Cache = Record<string, number>;

function apply(cache: Cache, deltas: BalanceDelta[]): void {
  for (const d of deltas) {
    // Mirrors the server-side $round in roundedBalanceIncrement().
    cache[d.accountId] =
      Math.round(((cache[d.accountId] ?? 0) + d.delta) * 100) / 100;
  }
}

function post(ledger: LedgerEntry[], cache: Cache, tx: LedgerEntry): void {
  ledger.push(tx);
  apply(cache, netBalanceDeltas(transactionBalanceDeltas(tx)));
}

function expectConsistent(
  cache: Cache,
  ledger: LedgerEntry[],
  accounts: string[],
): void {
  for (const acc of accounts) {
    expect({ acc, balance: cache[acc] ?? 0 }).toEqual({
      acc,
      balance: deriveBalanceFromLedger(acc, ledger),
    });
  }
}

describe("account deletion keeps every remaining account consistent", () => {
  // The audit's example: transfer 5000 Wallet→Savings, spend 5000 from
  // Savings, delete Savings. Wallet must not change.
  function scenario() {
    const ledger: LedgerEntry[] = [];
    const cache: Cache = {};
    post(ledger, cache, { type: "opening", amount: 5000, toAccountId: "wallet" });
    post(ledger, cache, {
      type: "transfer",
      amount: 5000,
      fromAccountId: "wallet",
      toAccountId: "savings",
    });
    post(ledger, cache, { type: "expense", amount: 5000, fromAccountId: "savings" });
    return { ledger, cache };
  }

  it("allows deleting the emptied account and changes no other balance", () => {
    const { ledger, cache } = scenario();
    expect(cache).toEqual({ wallet: 0, savings: 0 });

    const check = checkAccountDeletable(
      cache.savings,
      deriveBalanceFromLedger("savings", ledger),
    );
    expect(check).toEqual({ ok: true });

    // Deletion = soft-delete Savings (cache pinned to 0); the ledger and
    // every other cache entry are left exactly as they were.
    const walletBefore = cache.wallet;
    cache.savings = 0;

    expect(cache.wallet).toBe(walletBefore);
    expectConsistent(cache, ledger, ["wallet", "savings"]);
  });

  it("the old counterparty reversal would have minted 5000 for Wallet", () => {
    // Regression guard documenting WHY deletion must not touch counterparties:
    // reversing the transfer's other side while keeping the row makes Wallet's
    // cache disagree with its ledger — the next recompute takes it back.
    const { ledger, cache } = scenario();
    for (const t of ledger) {
      if (t.type === "transfer" && t.toAccountId === "savings") {
        apply(cache, [{ accountId: String(t.fromAccountId), delta: t.amount }]);
      }
    }
    expect(cache.wallet).toBe(5000);
    expect(deriveBalanceFromLedger("wallet", ledger)).toBe(0);
  });

  it("blocks deletion while the account holds money (by cache or by ledger)", () => {
    expect(checkAccountDeletable(250, 250)).toEqual({ ok: false, outstanding: 250 });
    // A drifted cache reading 0 can't hide ledger money that would vanish.
    expect(checkAccountDeletable(0, 99.5)).toEqual({ ok: false, outstanding: 99.5 });
    expect(checkAccountDeletable(-10, -10)).toEqual({ ok: false, outstanding: -10 });
  });

  it("tolerates float residue when judging 'empty'", () => {
    expect(checkAccountDeletable(1e-13, -2e-14)).toEqual({ ok: true });
    expect(checkAccountDeletable(0.1 + 0.2 - 0.3, 0)).toEqual({ ok: true });
  });

  it("blocks (rather than throws on) a legacy non-finite balance", () => {
    expect(checkAccountDeletable(Infinity, 0)).toEqual({
      ok: false,
      outstanding: Infinity,
    });
  });

  it("undoing a transfer into a deleted account would have to move it (so the API refuses)", () => {
    // After Savings is deleted it's frozen at 0 = its derived balance. Deleting
    // the transfer would have to debit Savings by 5000 — applyBalanceDeltas
    // only matches active accounts, so the route answers 409 instead.
    const deltas = deletionBalanceDeltas({
      type: "transfer",
      amount: 5000,
      fromAccountId: "wallet",
      toAccountId: "savings",
    });
    expect(deltas).toContainEqual({ accountId: "savings", delta: -5000 });
  });
});

describe("random create/edit/delete sequences keep cache === ledger", () => {
  // Deterministic PRNG so a failure reproduces.
  function rng(seed: number) {
    return () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
  }
  const ACCOUNTS = ["A", "B", "C", "D"];

  function randomTx(rand: () => number): LedgerEntry {
    const pick = () => ACCOUNTS[Math.floor(rand() * ACCOUNTS.length)];
    // 2dp amounts — the only kind the schemas admit.
    const amount = Math.round((rand() * 10000 + 0.01) * 100) / 100;
    const r = rand();
    if (r < 0.3) return { type: "income", amount, toAccountId: pick() };
    if (r < 0.6) return { type: "expense", amount, fromAccountId: pick() };
    if (r < 0.9) {
      const from = pick();
      let to = pick();
      while (to === from) to = pick();
      return { type: "transfer", amount, fromAccountId: from, toAccountId: to };
    }
    return rand() < 0.5
      ? { type: "adjustment", amount, toAccountId: pick() }
      : { type: "adjustment", amount, fromAccountId: pick() };
  }

  it.each([1, 7, 42, 1234])("seed %i", (seed) => {
    const rand = rng(seed);
    const ledger: LedgerEntry[] = [];
    const cache: Cache = {};
    for (let step = 0; step < 400; step++) {
      const op = rand();
      if (op < 0.6 || ledger.length === 0) {
        post(ledger, cache, randomTx(rand));
      } else if (op < 0.8) {
        const i = Math.floor(rand() * ledger.length);
        const next = randomTx(rand);
        apply(cache, editBalanceDeltas(ledger[i], next));
        ledger[i] = next;
      } else {
        const i = Math.floor(rand() * ledger.length);
        const [removed] = ledger.splice(i, 1);
        apply(cache, deletionBalanceDeltas(removed));
      }
    }
    expectConsistent(cache, ledger, ACCOUNTS);
  });
});
