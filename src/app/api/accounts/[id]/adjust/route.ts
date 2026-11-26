// app/api/accounts/[id]/adjust/route.ts
//
// POST → set an account's balance to a target value by booking an
// `adjustment` transaction for the difference (target − current).
//
// Why a transaction instead of writing Account.balance directly:
// balance is derived from the transaction log (see lib/recomputeBalance.ts),
// so a bare field write would be wiped by the next recompute. An adjustment
// row keeps the value derivable and leaves an audit trail of the correction.
// Adjustments are excluded from income/expense reports.
import { connectToDatabase } from "@/lib/mongodb";
import Account from "@/models/Account";
import Transaction from "@/models/Transaction";
import { adjustBalanceSchema } from "@/validations/account";
import { isObjectId } from "@/validations/common";
import { getUserId } from "@/lib/mobileAuth";
import { runInTransaction, TxAbort } from "@/lib/mongoTransaction";
import { roundMoney } from "@/lib/money";

const NOT_FOUND = {
  message: "Account not found",
  type: "error",
  success: false,
} as const;

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const userId = await getUserId(req);
  if (!userId) {
    return Response.json(
      { message: "Unauthorized", type: "error", success: false },
      { status: 401 },
    );
  }

  const { id } = await params;
  if (!isObjectId(id)) return Response.json(NOT_FOUND, { status: 404 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json(
      { message: "Request body must be valid JSON", type: "error", success: false },
      { status: 400 },
    );
  }
  const parsed = adjustBalanceSchema.safeParse(body);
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
  const target = roundMoney(parsed.data.balance);

  try {
    await connectToDatabase();

    const outcome = await runInTransaction(async (session) => {
      // Read the balance INSIDE the transaction: the delta must be computed
      // against the value we're about to replace. Previously it came from a
      // read before the transaction, so a transaction landing in between made
      // the adjustment overshoot or undershoot the target.
      const account = await Account.findOne({
        _id: id,
        userId,
        isDeleted: { $ne: true },
      }).session(session ?? null);
      if (!account) throw new TxAbort(404, NOT_FOUND);

      // Mirror the PUT restrictions: system/goal/investment balances are owned
      // by dedicated flows (goal contributions, holding buys/sells) and must not
      // be hand-adjusted here.
      if (account.type === "system") {
        throw new TxAbort(403, {
          message: "Cannot adjust system accounts",
          type: "warning",
          success: false,
        });
      }
      if (account.type === "goal" || account.type === "investment") {
        throw new TxAbort(403, {
          message: `Cannot adjust ${account.type} accounts here`,
          type: "warning",
          success: false,
        });
      }

      const current = account.balance ?? 0;
      const delta = roundMoney(target - current);
      if (delta === 0) return { changed: false as const, account };

      // delta > 0 → credit this account (toAccountId); delta < 0 → debit it.
      // amount is always positive; the sign lives in which side is set.
      const isCredit = delta > 0;
      await Transaction.create(
        [
          {
            userId,
            type: "adjustment",
            toAccountId: isCredit ? account._id : null,
            fromAccountId: isCredit ? null : account._id,
            amount: Math.abs(delta),
            category: "Balance Adjustment",
            description: parsed.data.note || "Balance adjustment",
            date: new Date(),
          },
        ],
        { session },
      );

      // Compare-and-set: land exactly on the target, and only if the balance
      // is still the one the delta was computed from. In a transaction a
      // concurrent write already conflicts (and is retried); the guard also
      // covers a standalone dev mongod.
      const updated = await Account.findOneAndUpdate(
        { _id: account._id, userId, isDeleted: { $ne: true }, balance: current },
        { $set: { balance: target } },
        { session, new: true },
      );
      if (!updated) {
        throw new TxAbort(409, {
          message: "The balance just changed. Refresh and try again.",
          type: "error",
          success: false,
        });
      }
      return { changed: true as const, account: updated };
    });

    if (!outcome.changed) {
      return Response.json(
        {
          message: "Balance is already at that amount",
          type: "info",
          success: true,
          data: outcome.account,
        },
        { status: 200 },
      );
    }

    return Response.json(
      {
        message: "Balance adjusted successfully",
        type: "success",
        success: true,
        data: outcome.account,
      },
      { status: 200 },
    );
  } catch (error) {
    if (error instanceof TxAbort) return error.toResponse();
    console.error("POST /api/accounts/[id]/adjust error:", error);
    return Response.json(
      { message: "Failed to adjust balance", type: "error", success: false },
      { status: 500 },
    );
  }
}
