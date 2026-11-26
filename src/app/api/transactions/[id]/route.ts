import { after } from "next/server";
import type { ClientSession, Types } from "mongoose";
import Transaction from "@/models/Transaction";
import Holding from "@/models/Holding";
import { getUserId } from "@/lib/mobileAuth";
import { connectToDatabase } from "@/lib/mongodb";
import { runInTransaction, TxAbort } from "@/lib/mongoTransaction";
import {
  resolveTransactionEdit,
  updateTransactionSchema,
} from "@/validations/transaction";
import { isObjectId } from "@/validations/common";
import {
  AccountUnavailableError,
  applyBalanceDeltas,
  deletionBalanceDeltas,
  editBalanceDeltas,
  syncGoalCompletion,
} from "@/lib/recomputeBalance";

const unauthorized = () =>
  Response.json(
    { success: false, type: "error", message: "Unauthorized" },
    { status: 401 },
  );

const NOT_FOUND = {
  success: false,
  type: "error",
  message: "Transaction not found",
} as const;
const notFound = () => Response.json(NOT_FOUND, { status: 404 });

// A balance write hit an account that's soft-deleted (frozen at 0 so account
// deletion never moves other balances) or not the caller's.
const accountUnavailable = () =>
  Response.json(
    {
      success: false,
      type: "error",
      message:
        "This transaction involves an account that has been deleted or isn't available, so its amount or accounts can't be changed.",
    },
    { status: 409 },
  );

// Buy/sell rows are the cash leg of a holding update (quantity, average cost,
// realized P&L). Editing or deleting just this leg would leave the position
// out of sync with the money, so while the holding exists they're managed
// from the investment screen. Once the holding itself is deleted the row is
// plain history and becomes editable again.
async function assertNotHoldingLinked(
  holdingId: Types.ObjectId | null | undefined,
  userId: string,
  session: ClientSession | undefined,
): Promise<void> {
  if (!holdingId) return;
  const holdingExists = await Holding.exists({ _id: holdingId, userId }).session(
    session ?? null,
  );
  if (holdingExists) {
    throw new TxAbort(409, {
      success: false,
      type: "warning",
      message:
        "This transaction belongs to an investment. Manage this from the investment instead.",
    });
  }
}

const idsOf = (...ids: unknown[]): string[] =>
  Array.from(new Set(ids.filter(Boolean).map((v) => String(v))));

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const userId = await getUserId(req);
  if (!userId) {
    return unauthorized();
  }
  const { id } = await params;
  if (!isObjectId(id)) return notFound();
  try {
    await connectToDatabase();
    const transaction = await Transaction.findOne({ _id: id, userId });
    if (!transaction) {
      return notFound();
    }
    return Response.json({
      message: "Transaction Fetched Successfully",
      type: "success",
      success: true,
      data: transaction,
    });
  } catch (error) {
    console.error("GET /api/transactions/[id] error:", error);
    return Response.json(
      { message: "Failed to fetch transaction", type: "error", success: false },
      { status: 500 },
    );
  }
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const userId = await getUserId(req);

  if (!userId) {
    return unauthorized();
  }

  const { id } = await params;
  if (!isObjectId(id)) return notFound();

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json(
      { success: false, type: "error", message: "Request body must be valid JSON" },
      { status: 400 },
    );
  }

  // Validate with Zod
  const parsed = updateTransactionSchema.safeParse(body);
  if (!parsed.success) {
    const fieldErrors = parsed.error.flatten().fieldErrors;
    return Response.json(
      {
        message: "Validation failed",
        type: "error",
        success: false,
        errors: fieldErrors,
      },
      { status: 422 },
    );
  }

  try {
    await connectToDatabase();

    const { transaction, touched } = await runInTransaction(async (session) => {
      // Read the current row INSIDE the transaction — the reversal must be
      // computed from the version we're about to overwrite, not one read
      // before a concurrent edit landed.
      const old = await Transaction.findOne({ _id: id, userId }).session(
        session ?? null,
      );
      if (!old) throw new TxAbort(404, NOT_FOUND);
      await assertNotHoldingLinked(old.holdingId, userId, session);

      // The balance effect is computed from the FULL effective document —
      // stored values with the (possibly partial) patch laid over them — so
      // a category-only swipe can't zero the amount. Also validates the
      // merged row: category vs. effective type, required account sides,
      // transfer from ≠ to.
      const resolved = resolveTransactionEdit(old, parsed.data);
      if (!resolved.success) {
        throw new TxAbort(422, {
          message: "Validation failed",
          type: "error",
          success: false,
          errors: resolved.errors,
        });
      }

      const before = {
        type: old.type,
        amount: old.amount,
        fromAccountId: old.fromAccountId,
        toAccountId: old.toAccountId,
      };

      // Compare-and-set on the money fields the deltas were computed from.
      // In a transaction a concurrent edit already surfaces as a (retried)
      // write conflict; this guard also keeps a standalone dev mongod from
      // double-applying.
      const updated = await Transaction.findOneAndUpdate(
        {
          _id: id,
          userId,
          type: old.type,
          amount: old.amount,
          fromAccountId: old.fromAccountId ?? null,
          toAccountId: old.toAccountId ?? null,
        },
        { $set: resolved.set },
        { session, new: true, runValidators: true },
      );
      if (!updated) {
        throw new TxAbort(409, {
          success: false,
          type: "error",
          message:
            "This transaction was changed by another request. Refresh and try again.",
        });
      }

      // Reverse the old effect and apply the new one as a single netted
      // write per account (a category-only edit writes no balances at all).
      await applyBalanceDeltas(
        editBalanceDeltas(before, resolved.effective),
        userId,
        session,
      );

      return {
        transaction: updated,
        touched: idsOf(
          before.fromAccountId,
          before.toAccountId,
          resolved.effective.fromAccountId,
          resolved.effective.toAccountId,
        ),
      };
    });

    // Re-sync goal completion for every account this edit touched (old +
    // new). Bidirectional, so reducing the amount can un-complete.
    after(() => syncGoals(touched));

    return Response.json(
      {
        message: "Transaction Updated Successfully",
        type: "success",
        success: true,
        data: transaction,
      },
      { status: 200 },
    );
  } catch (error) {
    if (error instanceof TxAbort) return error.toResponse();
    if (error instanceof AccountUnavailableError) return accountUnavailable();
    console.error("PUT /api/transactions/[id] error:", error);
    return Response.json(
      { message: "Failed to update transaction", type: "error", success: false },
      { status: 500 },
    );
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const userId = await getUserId(req);

  if (!userId) {
    return unauthorized();
  }

  const { id } = await params;
  if (!isObjectId(id)) return notFound();

  try {
    await connectToDatabase();

    const touched = await runInTransaction(async (session) => {
      const existing = await Transaction.findOne({ _id: id, userId })
        .select("holdingId")
        .session(session ?? null);
      if (!existing) throw new TxAbort(404, NOT_FOUND);
      await assertNotHoldingLinked(existing.holdingId, userId, session);

      // Delete FIRST and reverse from the row actually removed. A double tap
      // (or two devices) racing here: only one findOneAndDelete returns the
      // document; the other gets null and reverses nothing — previously both
      // reversed the balance.
      const removed = await Transaction.findOneAndDelete(
        { _id: id, userId },
        { session },
      );
      if (!removed) throw new TxAbort(404, NOT_FOUND);

      await applyBalanceDeltas(deletionBalanceDeltas(removed), userId, session);
      return idsOf(removed.fromAccountId, removed.toAccountId);
    });

    // Re-sync goal completion for any goal accounts this deletion touched.
    // Removing money from a goal account may bring it back below target.
    after(() => syncGoals(touched));

    return Response.json(
      {
        message: "Transaction deleted and balances updated",
        type: "success",
        success: true,
      },
      { status: 200 },
    );
  } catch (error) {
    if (error instanceof TxAbort) return error.toResponse();
    if (error instanceof AccountUnavailableError) return accountUnavailable();
    console.error("DELETE /api/transactions/[id] error:", error);
    return Response.json(
      { message: "Failed to delete transaction", type: "error", success: false },
      { status: 500 },
    );
  }
}

async function syncGoals(accountIds: string[]): Promise<void> {
  const results = await Promise.allSettled(
    accountIds.map((accId) => syncGoalCompletion(accId)),
  );
  for (const r of results) {
    if (r.status === "rejected") {
      console.error("Goal completion sync failed:", r.reason);
    }
  }
}
