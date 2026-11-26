// POST /api/transactions/import/commit
//
// Step 2 of the two-step import. Takes the reviewed rows + target account,
// re-derives each fingerprint server-side (never trusts a client hash),
// skips anything already imported, bulk-inserts the rest as transactions, and
// recomputes the account balance from the full transaction log.

import { NextRequest } from "next/server";
import mongoose from "mongoose";
import { getUserId } from "@/lib/mobileAuth";
import { connectToDatabase } from "@/lib/mongodb";
import Account from "@/models/Account";
import Transaction from "@/models/Transaction";
import { checkRateLimit } from "@/lib/rateLimit";
import { importCommitSchema } from "@/validations/import";
import { fingerprint, dedupGroupKey } from "@/lib/import/normalize";
import {
  recomputeAccountBalance,
  deriveAccountBalance,
} from "@/lib/recomputeBalance";
import { runInTransaction } from "@/lib/mongoTransaction";
import { isZeroMoney, roundMoney } from "@/lib/money";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const userId = await getUserId(req);
  if (!userId) {
    return Response.json(
      { message: "Unauthorized", type: "error", success: false },
      { status: 401 },
    );
  }

  const rl = checkRateLimit(`${userId}:import-commit`, {
    limit: 10,
    windowMs: 60_000,
  });
  if (!rl.allowed) {
    return Response.json(
      { message: "Too many imports. Please wait a moment.", success: false },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json(
      { message: "Request body must be valid JSON", type: "error", success: false },
      { status: 400 },
    );
  }

  try {
    // Row count is capped by the schema (MAX_IMPORT_ROWS = 10,000).
    const parsed = importCommitSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        {
          message: "Validation failed",
          success: false,
          errors: parsed.error.flatten().fieldErrors,
        },
        { status: 422 },
      );
    }
    const { accountId, rows } = parsed.data;

    await connectToDatabase();

    const account = await Account.findOne({
      _id: accountId,
      userId,
      isDeleted: { $ne: true },
    }).select("_id type");
    if (!account) {
      return Response.json(
        { message: "Account not found", success: false },
        { status: 404 },
      );
    }
    if (["system", "goal", "investment"].includes(account.type)) {
      return Response.json(
        {
          message:
            "Bank statements can only be imported into bank, cash, credit or other accounts.",
          success: false,
        },
        { status: 400 },
      );
    }

    // Build docs, recomputing the fingerprint from the economic fields so a
    // tampered client hash can't defeat dedup. The occurrence index is counted
    // in the same order preview used, so identical-looking distinct lines get
    // distinct hashes (and a true re-import still collapses).
    const occCounts = new Map<string, number>();
    const docs = rows.map((r) => {
      const signedAmount = r.type === "income" ? r.amount : -r.amount;
      const balance = r.balance ?? null;
      const gk = dedupGroupKey({
        dateIso: r.date,
        signedAmount,
        description: r.description,
        balance,
      });
      const occurrence = occCounts.get(gk) ?? 0;
      occCounts.set(gk, occurrence + 1);
      const importHash = fingerprint({
        accountId,
        dateIso: r.date,
        signedAmount,
        description: r.description,
        balance,
        occurrence,
      });
      const base = {
        userId,
        type: r.type,
        amount: roundMoney(r.amount),
        category: r.category,
        description: r.description,
        date: new Date(r.date),
        source: "import" as const,
        importHash,
      };
      return r.type === "income"
        ? { ...base, toAccountId: accountId }
        : { ...base, fromAccountId: accountId };
    });

    // App-level dedup: drop rows already imported, and collapse intra-batch
    // duplicates (the unique partial index is the DB-level backstop).
    const hashes = docs.map((d) => d.importHash);
    const existing = await Transaction.find({
      userId,
      importHash: { $in: hashes },
    }).select("importHash");
    const seen = new Set(existing.map((e) => e.importHash));
    const batchSeen = new Set<string>();
    const toInsert = docs.filter((d) => {
      if (seen.has(d.importHash) || batchSeen.has(d.importHash)) return false;
      batchSeen.add(d.importHash);
      return true;
    });
    const skipped = docs.length - toInsert.length;

    // Capture the pre-import state BEFORE inserting: the account's current
    // balance and its latest transaction date. This lets us decide whether the
    // statement being imported is NEWER than what's already here (→ it defines
    // the new balance) or OLDER (→ preserve the current balance; don't rewind).
    const reconcileHash = `import-opening:${accountId}`;
    let prevBalance = 0;
    let prevLatestIso: string | null = null;
    try {
      // Use the LOG-DERIVED balance, not the denormalized Account.balance cache
      // (which can drift) — otherwise an older import would bake cache drift into
      // a permanent anchor and defeat the Recompute self-heal.
      prevBalance = await deriveAccountBalance(accountId, { userId });
      const prevLatest = await Transaction.findOne({
        userId,
        $or: [{ fromAccountId: accountId }, { toAccountId: accountId }],
        importHash: { $ne: reconcileHash },
      })
        .sort({ date: -1 })
        .select("date");
      prevLatestIso = prevLatest
        ? prevLatest.date.toISOString().slice(0, 10)
        : null;
    } catch (e) {
      console.error("import commit: pre-state capture failed", e);
    }

    // ordered:false → a stray duplicate (concurrent double-submit) is skipped by
    // the unique index instead of aborting the whole batch. May insert 0 rows on
    // a full re-submit — that's fine, we still reconcile the balance below.
    //
    // Deliberately NOT inside runInTransaction: inside a transaction any write
    // error (including that tolerated duplicate) aborts everything, and the
    // unique importHash index already makes a retry idempotent. The balance is
    // never $inc'd here — it's re-derived from the log (CAS) after the anchor.
    let inserted = 0;
    if (toInsert.length > 0) {
      try {
        const res = await Transaction.insertMany(toInsert, { ordered: false });
        inserted = res.length;
      } catch (bulkErr: unknown) {
        const e = bulkErr as {
          code?: number;
          writeErrors?: Array<{ code?: number; err?: { code?: number } }>;
          insertedDocs?: unknown[];
        };
        const errs = Array.isArray(e?.writeErrors) ? e.writeErrors : [];
        // Only tolerate errors that are ENTIRELY duplicate-key (11000) races.
        // A real insert failure (validation/cast/timeout on a subset) must not
        // be silently reported as success.
        const allDuplicates =
          e?.code === 11000 ||
          (errs.length > 0 &&
            errs.every((w) => (w?.code ?? w?.err?.code) === 11000));
        if (!allDuplicates) throw bulkErr;
        inserted = Array.isArray(e.insertedDocs)
          ? e.insertedDocs.length
          : toInsert.length - errs.length;
      }
    }

    // ── Reconcile the account balance to the statement (order-independent) ──
    // The account balance must equal the LATEST statement's closing balance —
    // exactly what the "Balance is now ₹X" message promises. We hit that target
    // by booking ONE anchor transaction for the difference, so the result is
    // independent of how many rows actually inserted (robust to duplicates/gaps):
    //   • newer / first statement → target = this statement's closingBalance
    //   • same statement          → target = closingBalance (idempotent)
    //   • OLDER statement         → target = the balance already shown (no rewind)
    // The anchor is kept unique per account by a fixed importHash and recomputed
    // every import so it never accumulates.
    const thisLatest = rows.reduce(
      (max, r) => (r.date > max ? r.date : max),
      rows[0].date,
    );
    const thisEarliest = rows.reduce(
      (min, r) => (r.date < min ? r.date : min),
      rows[0].date,
    );
    const isNewest = !prevLatestIso || thisLatest >= prevLatestIso;

    // Derive the statement's closing balance from the rows themselves (don't
    // trust the client scalar): the running balance of the latest-dated row that
    // carries one. `serverClosing` is null for a balance-less statement.
    const rowsWithBalance = rows.filter((r) => typeof r.balance === "number");
    let serverClosing: number | null = null;
    if (rowsWithBalance.length > 0) {
      const latestRow = rowsWithBalance.reduce((a, b) =>
        b.date >= a.date ? b : a,
      );
      serverClosing = latestRow.balance as number;
    }

    // Only reconcile when the statement actually carries balances:
    //   • newest statement → snap to its closing balance
    //   • older statement  → preserve the current (log-derived) balance (no rewind)
    //   • balance-less      → target stays null: no anchor, the inserted rows
    //                          define the balance (a bank CSV with no balance
    //                          column must NOT be zeroed back to the old balance).
    let target: number | null = null;
    if (serverClosing != null) {
      target = isNewest ? serverClosing : prevBalance;
    }

    let anchorBooked = 0;
    if (target != null) {
      const anchorTarget = target;
      try {
        // Replace-the-anchor is one atomic unit: delete the prior anchor,
        // derive the base from the real rows (in-session, so it sees exactly
        // that state), book the new anchor. Previously a failure between the
        // delete and the create left the account with NO anchor — its balance
        // silently jumped by the old anchor's amount.
        anchorBooked = await runInTransaction(async (session) => {
          await Transaction.deleteOne(
            { userId, importHash: reconcileHash },
            { session },
          );
          const base = await deriveAccountBalance(accountId, { userId, session });
          const diff = roundMoney(anchorTarget - base);
          if (isZeroMoney(diff)) return 0;
          const anchorDoc =
            diff > 0
              ? {
                  userId,
                  type: "opening" as const,
                  toAccountId: accountId,
                  amount: diff,
                  category: "Opening Balance",
                  description: "Opening balance (before imported statement)",
                  date: new Date(thisEarliest),
                  source: "import" as const,
                  importHash: reconcileHash,
                }
              : {
                  userId,
                  type: "adjustment" as const,
                  fromAccountId: accountId,
                  amount: roundMoney(-diff),
                  category: "Adjustment",
                  description: "Statement reconciliation",
                  date: new Date(thisEarliest),
                  source: "import" as const,
                  importHash: reconcileHash,
                };
          await Transaction.create([anchorDoc], { session });
          return diff;
        });
      } catch (recErr) {
        console.error("import commit: reconcile failed", recErr);
      }
    }

    // Re-derive the account balance from the full transaction log. Idempotent
    // and authoritative. If it fails, the rows are still safely inserted (and
    // dedup makes a retry safe), so we don't fail the whole import — the balance
    // self-heals on the next write or via the "Recompute" action. We return the
    // ACTUAL resulting balance so the client shows the truth, not an assumption.
    let balanceRecomputed = true;
    let finalBalance: number | null = null;
    try {
      // CAS-based (see lib/recomputeBalance): can't clobber a concurrent $inc
      // from a transaction posted while the import was running.
      const result = await recomputeAccountBalance(accountId, { userId });
      finalBalance = result.computed;
    } catch (recomputeErr) {
      balanceRecomputed = false;
      console.error("import commit: balance recompute failed", recomputeErr);
    }

    if (inserted === 0 && anchorBooked === 0) {
      return Response.json({
        success: true,
        message: "Everything in this file was already imported.",
        inserted: 0,
        skipped,
        balance: finalBalance,
      });
    }

    return Response.json({
      success: true,
      message: `Imported ${inserted} transaction${inserted === 1 ? "" : "s"}${
        skipped ? `, skipped ${skipped} duplicate${skipped === 1 ? "" : "s"}` : ""
      }.${balanceRecomputed ? "" : " Balance will refresh shortly."}`,
      inserted,
      skipped,
      balanceRecomputed,
      balance: finalBalance,
    });
  } catch (error) {
    if (error instanceof mongoose.Error.ValidationError) {
      return Response.json(
        { message: "Some rows were invalid", success: false },
        { status: 422 },
      );
    }
    console.error("POST /api/transactions/import/commit error:", error);
    return Response.json(
      { message: "Failed to import transactions", success: false },
      { status: 500 },
    );
  }
}
