// lib/recomputeBalance.ts
//
// Single source of truth for deriving Account.balance from Transactions.
// Account.balance is a denormalized cache that gets incremented on every
// transaction write. If any write path skips that increment (a future feature,
// a manual DB edit, a partial failure), the balance drifts.
//
// This utility re-derives the cache from the transaction log. Use it from:
// - User-triggered "fix my balance" actions in the UI
// - A periodic job that runs nightly across all accounts
// - After bulk imports / migrations / data fixes
//
// The conventions match POST /api/transactions:
//   income     → toAccountId   gets +amount
//   expense    → fromAccountId gets -amount
//   transfer   → fromAccountId gets -amount AND toAccountId gets +amount
//   opening    → toAccountId   gets +amount  (initial balance at creation)
//   adjustment → toAccountId   gets +amount  OR  fromAccountId gets -amount
//                (manual correction; direction depends on which side is set)
//
// The invariant every write path must preserve, for every account:
//   account.balance === deriveAccountBalance(account)   (at paisa precision)

import mongoose, { type ClientSession } from "mongoose";
import Account from "@/models/Account";
import Transaction from "@/models/Transaction";
import Goal from "@/models/Goal";
import { runInTransaction } from "@/lib/mongoTransaction";
import {
  isZeroMoney,
  roundMoney,
  roundMoneyLenient,
  roundedBalanceIncrement,
} from "@/lib/money";

export interface RecomputeResult {
  accountId: string;
  previous: number;
  computed: number;
  drift: number;
  updated: boolean;
  goalId?: string;
  goalCompletionChanged?: boolean;
}

export interface BalanceDelta {
  accountId: string;
  delta: number;
}

/** The money-moving fields of a transaction row. */
export interface LedgerEntry {
  type: string;
  amount: number;
  fromAccountId?: unknown;
  toAccountId?: unknown;
}

// The single source of truth (JS side) for how a transaction moves money,
// mirroring the aggregation conventions in deriveAccountBalance(). Used by the
// transaction create/update/delete routes so every write path applies — and
// reverses — balances identically. Returns one entry per affected account.
//
//   income / opening → toAccountId   +amount
//   expense          → fromAccountId -amount
//   transfer         → fromAccountId -amount AND toAccountId +amount
//   adjustment       → toAccountId   +amount  OR  fromAccountId -amount
export function transactionBalanceDeltas(t: LedgerEntry): BalanceDelta[] {
  const from = t.fromAccountId ? String(t.fromAccountId) : undefined;
  const to = t.toAccountId ? String(t.toAccountId) : undefined;
  const amt = Number.isFinite(t.amount) ? t.amount : 0;
  const out: BalanceDelta[] = [];
  switch (t.type) {
    case "income":
    case "opening":
      if (to) out.push({ accountId: to, delta: amt });
      break;
    case "expense":
      if (from) out.push({ accountId: from, delta: -amt });
      break;
    case "transfer":
      if (from) out.push({ accountId: from, delta: -amt });
      if (to) out.push({ accountId: to, delta: amt });
      break;
    case "adjustment":
      // Direction depends on which side the manual adjustment was booked to.
      if (to) out.push({ accountId: to, delta: amt });
      if (from) out.push({ accountId: from, delta: -amt });
      break;
  }
  return out;
}

/**
 * Collapse deltas to one rounded entry per account (first-seen order) and
 * drop the ones that net to zero — e.g. a category-only edit, or a transfer
 * edited from A→B to A→B with the same amount, writes no balances at all.
 */
export function netBalanceDeltas(deltas: BalanceDelta[]): BalanceDelta[] {
  const sums = new Map<string, number>();
  for (const d of deltas) {
    sums.set(d.accountId, (sums.get(d.accountId) ?? 0) + d.delta);
  }
  const out: BalanceDelta[] = [];
  for (const [accountId, sum] of sums) {
    const delta = roundMoney(sum);
    if (delta !== 0) out.push({ accountId, delta });
  }
  return out;
}

export function reverseBalanceDeltas(deltas: BalanceDelta[]): BalanceDelta[] {
  // `0 - x` rather than `-x` so a zero delta stays +0.
  return deltas.map((d) => ({ accountId: d.accountId, delta: 0 - d.delta }));
}

/** Balance writes for deleting `tx`: exactly undo its effect. */
export function deletionBalanceDeltas(tx: LedgerEntry): BalanceDelta[] {
  return netBalanceDeltas(reverseBalanceDeltas(transactionBalanceDeltas(tx)));
}

/** Balance writes for editing `before` into `after`: undo old, apply new. */
export function editBalanceDeltas(
  before: LedgerEntry,
  after: LedgerEntry,
): BalanceDelta[] {
  return netBalanceDeltas([
    ...reverseBalanceDeltas(transactionBalanceDeltas(before)),
    ...transactionBalanceDeltas(after),
  ]);
}

/**
 * Pure mirror of deriveAccountBalance() over an in-memory ledger. Lets tests
 * check the cache invariant without a database. (Identical to the Mongo
 * aggregation for every row the API can create; the two differ only for a
 * self-transfer from === to, which validation rejects.)
 */
export function deriveBalanceFromLedger(
  accountId: string,
  ledger: LedgerEntry[],
): number {
  let total = 0;
  for (const t of ledger) {
    for (const d of transactionBalanceDeltas(t)) {
      if (d.accountId === accountId) total += d.delta;
    }
  }
  return roundMoney(total);
}

export type DeletionCheck = { ok: true } | { ok: false; outstanding: number };

/**
 * Deleting an account is a pure soft-delete: its transactions stay as
 * permanent history and NO other account's balance is touched. Every other
 * account's cached balance already equals its derived balance (which counts
 * its side of any transfer with the deleted account), so leaving them alone
 * is exactly what keeps the invariant true for every remaining account.
 *
 * (The previous implementation "reversed the counterparty side" of transfers
 * while keeping the rows — e.g. transfer 5000 Wallet→Savings, spend 5000 from
 * Savings, delete Savings → Wallet gained 5000 that the ledger didn't back,
 * and the next recompute silently took it away again.)
 *
 * The one precondition is that the account itself holds nothing — by its
 * cached balance AND by its ledger — so soft-deleting it (and pinning its
 * cache to 0) loses no money and keeps cache === derived for it too.
 */
export function checkAccountDeletable(
  cachedBalance: number,
  derivedBalance: number,
): DeletionCheck {
  if (!isZeroMoney(cachedBalance)) {
    return { ok: false, outstanding: roundMoneyLenient(cachedBalance) };
  }
  if (!isZeroMoney(derivedBalance)) {
    return { ok: false, outstanding: roundMoneyLenient(derivedBalance) };
  }
  return { ok: true };
}

/** A balance write targeted an account that is missing, foreign or deleted. */
export class AccountUnavailableError extends Error {
  readonly accountId: string;
  constructor(accountId: string) {
    super(`Account ${accountId} is unavailable (deleted or not owned)`);
    this.name = "AccountUnavailableError";
    this.accountId = accountId;
  }
}

// Mongoose 9 rejects array (pipeline) updates unless explicitly enabled;
// Mongoose 8 ignores the flag. Spread (not inlined) so the extra key isn't
// tripped by the update-options excess-property check.
const PIPELINE_UPDATE = { updatePipeline: true } as const;

/**
 * Apply balance deltas atomically: one rounded pipeline increment per
 * account, scoped to { _id, userId } (a forged/foreign id can never be moved
 * — cross-tenant IDOR) and to ACTIVE accounts. Throws AccountUnavailableError
 * when a target doesn't match; inside runInTransaction that rolls back the
 * whole write. Soft-deleted accounts are thereby frozen at their (zero)
 * balance, which is what keeps checkAccountDeletable()'s guarantee true
 * after the fact.
 */
export async function applyBalanceDeltas(
  deltas: BalanceDelta[],
  userId: string | mongoose.Types.ObjectId,
  session: ClientSession | undefined,
): Promise<void> {
  for (const d of netBalanceDeltas(deltas)) {
    const res = await Account.updateOne(
      { _id: d.accountId, userId, isDeleted: { $ne: true } },
      roundedBalanceIncrement(d.delta),
      { session, ...PIPELINE_UPDATE },
    );
    if (res.matchedCount !== 1) throw new AccountUnavailableError(d.accountId);
  }
}

// Compute the canonical balance for one account from its transactions.
// Does not write — pure derivation. Useful when you want to dry-run.
// Pass `userId` to count only that owner's rows (matching the owner-scoped
// increments the routes apply) and `session` to read inside a transaction.
export async function deriveAccountBalance(
  accountId: string | mongoose.Types.ObjectId,
  opts: {
    userId?: string | mongoose.Types.ObjectId;
    session?: ClientSession;
  } = {},
): Promise<number> {
  const _id = new mongoose.Types.ObjectId(accountId.toString());
  const match: Record<string, unknown> = {
    $or: [{ fromAccountId: _id }, { toAccountId: _id }],
  };
  if (opts.userId) {
    match.userId = new mongoose.Types.ObjectId(opts.userId.toString());
  }

  const [agg] = await Transaction.aggregate<{ total: number }>([
    { $match: match },
    {
      $group: {
        _id: null,
        total: {
          $sum: {
            $switch: {
              branches: [
                {
                  case: {
                    $and: [
                      { $eq: ["$type", "income"] },
                      { $eq: ["$toAccountId", _id] },
                    ],
                  },
                  then: "$amount",
                },
                {
                  case: {
                    $and: [
                      { $eq: ["$type", "expense"] },
                      { $eq: ["$fromAccountId", _id] },
                    ],
                  },
                  then: { $multiply: ["$amount", -1] },
                },
                {
                  case: {
                    $and: [
                      { $eq: ["$type", "transfer"] },
                      { $eq: ["$toAccountId", _id] },
                    ],
                  },
                  then: "$amount",
                },
                {
                  case: {
                    $and: [
                      { $eq: ["$type", "transfer"] },
                      { $eq: ["$fromAccountId", _id] },
                    ],
                  },
                  then: { $multiply: ["$amount", -1] },
                },
                // opening balance: always a credit to the account it created
                {
                  case: {
                    $and: [
                      { $eq: ["$type", "opening"] },
                      { $eq: ["$toAccountId", _id] },
                    ],
                  },
                  then: "$amount",
                },
                // manual adjustment, credit side (balance was raised)
                {
                  case: {
                    $and: [
                      { $eq: ["$type", "adjustment"] },
                      { $eq: ["$toAccountId", _id] },
                    ],
                  },
                  then: "$amount",
                },
                // manual adjustment, debit side (balance was lowered)
                {
                  case: {
                    $and: [
                      { $eq: ["$type", "adjustment"] },
                      { $eq: ["$fromAccountId", _id] },
                    ],
                  },
                  then: { $multiply: ["$amount", -1] },
                },
              ],
              default: 0,
            },
          },
        },
      },
    },
  ]).session(opts.session ?? null);

  // $sum over doubles accumulates binary noise; the cache is kept at 2dp.
  return roundMoneyLenient(agg?.total ?? 0);
}

const MAX_RECOMPUTE_ATTEMPTS = 3;

// Recompute one account's balance from transactions, write the corrected
// value, and sync any linked goal's `isCompleted` flag.
//
// Derivation and write run in one transaction (consistent snapshot: the
// balance and the rows it's derived from are read at the same point), and
// the write is a compare-and-set on the balance that was read. A concurrent
// `$inc` therefore can't be overwritten: in a transaction it surfaces as a
// write conflict (retried by withTransaction); on a standalone dev mongod the
// CAS misses and we re-derive.
export async function recomputeAccountBalance(
  accountId: string | mongoose.Types.ObjectId,
  opts: { userId?: string | mongoose.Types.ObjectId } = {},
): Promise<RecomputeResult> {
  for (let attempt = 1; attempt <= MAX_RECOMPUTE_ATTEMPTS; attempt++) {
    const outcome = await runInTransaction(async (session) => {
      const filter: Record<string, unknown> = { _id: accountId };
      if (opts.userId) filter.userId = opts.userId;
      const account = await Account.findOne(filter)
        .select("balance type userId")
        .session(session ?? null);
      if (!account) {
        throw new Error(`Account ${accountId} not found`);
      }

      const previous = account.balance ?? 0;
      const computed = await deriveAccountBalance(account._id, {
        userId: account.userId,
        session,
      });

      // Write whenever the stored value differs at all — that also strips
      // sub-paisa float residue left by legacy `$inc`s.
      if (previous !== computed) {
        const res = await Account.updateOne(
          {
            _id: account._id,
            // A legacy doc may lack the field (hydrated as the 0 default).
            balance: previous === 0 ? { $in: [0, null] } : previous,
          },
          { $set: { balance: computed } },
          { session },
        );
        if (res.matchedCount !== 1) return null; // raced a concurrent write
      }

      return {
        accountId: String(account._id),
        type: account.type,
        previous,
        computed,
      };
    });

    if (!outcome) continue;

    const drift = roundMoneyLenient(outcome.computed - outcome.previous);
    const result: RecomputeResult = {
      accountId: outcome.accountId,
      previous: outcome.previous,
      computed: outcome.computed,
      drift,
      // "Drifted" means a real paisa-level correction, not float residue.
      updated: !isZeroMoney(drift),
    };

    // If this account backs a goal, re-sync the goal's completion status
    // (after commit — it's an idempotent flag flip, safe outside the txn).
    if (outcome.type === "goal") {
      const sync = await setGoalCompletion(outcome.accountId, outcome.computed);
      result.goalId = sync.goalId;
      result.goalCompletionChanged = sync.changed;
    }
    return result;
  }

  throw new Error(
    `Balance for account ${accountId} kept changing during recompute; try again`,
  );
}

// Bidirectional goal completion: complete when balance ≥ target, un-complete
// when it falls back below (money pulled out). A compare-and-set on the flag
// rather than doc.save(): atomic, never runs schema validators (so an overdue
// deadline can't make the sync throw), and exactly one concurrent caller sees
// `changed` — so the "Goal completed" notification fires once.
async function setGoalCompletion(
  accountId: string | mongoose.Types.ObjectId,
  balance: number,
): Promise<{
  goalId?: string;
  changed: boolean;
  isNowComplete?: boolean;
  goalName?: string;
}> {
  const goal = await Goal.findOne({ accountId })
    .select("_id target name")
    .lean();
  if (!goal) return { changed: false };

  const shouldBeComplete =
    roundMoneyLenient(balance) >= roundMoneyLenient(goal.target);
  const res = await Goal.updateOne(
    { _id: goal._id, isCompleted: { $ne: shouldBeComplete } },
    { $set: { isCompleted: shouldBeComplete } },
  );
  return {
    goalId: String(goal._id),
    changed: res.modifiedCount === 1,
    isNowComplete: shouldBeComplete,
    goalName: goal.name,
  };
}

// Sync a goal's `isCompleted` flag to its linked account's current balance.
// Bidirectional: marks complete when balance >= target, un-completes when
// balance falls back below target (e.g., money transferred out of the goal).
//
// Reads the account's *current* stored balance — call this AFTER you've
// committed the balance change for the transaction. Trusts the cache; use
// recomputeAccountBalance() if you suspect drift.
//
// Returns whether the completion flag changed (useful for notification logic).
export async function syncGoalCompletion(
  accountId: string | mongoose.Types.ObjectId | null | undefined,
): Promise<{ changed: boolean; isNowComplete?: boolean; goalName?: string }> {
  if (!accountId) return { changed: false };

  const account = await Account.findById(accountId).select("type balance");
  if (!account || account.type !== "goal") return { changed: false };

  const { changed, isNowComplete, goalName } = await setGoalCompletion(
    account._id,
    account.balance ?? 0,
  );
  return changed ? { changed, isNowComplete, goalName } : { changed: false };
}

// Recompute every account belonging to a user.
// Returns per-account results so the caller can report drift summaries.
export async function recomputeAllBalancesForUser(
  userId: string | mongoose.Types.ObjectId,
): Promise<RecomputeResult[]> {
  const accounts = await Account.find({ userId }).select("_id").lean();

  const results: RecomputeResult[] = [];
  for (const acc of accounts) {
    try {
      const result = await recomputeAccountBalance(acc._id, { userId });
      results.push(result);
    } catch (err) {
      console.error(`Recompute failed for account ${acc._id}`, err);
    }
  }
  return results;
}
