// app/api/holdings/[id]/sell/route.ts
//
// POST → reduce quantity. Records realized P&L = (sellPrice − avgCost) × qty.
//        Linked transfer transaction: investment account → cash account.
//        Holding stays in DB (isActive=false when fully sold) so realized P&L
//        is preserved for reporting.
import { connectToDatabase } from "@/lib/mongodb";
import Holding from "@/models/Holding";
import Account from "@/models/Account";
import Transaction from "@/models/Transaction";
import { sellHoldingSchema } from "@/validations/holding";
import { isObjectId } from "@/validations/common";
import { getUserId } from "@/lib/mobileAuth";
import { runInTransaction, TxAbort } from "@/lib/mongoTransaction";
import { userMoneyFormatter } from "@/lib/moneyFormat";
import {
  applySell,
  roundMoney,
  roundQuantity,
  roundUnitPrice,
} from "@/lib/money";
import {
  AccountUnavailableError,
  applyBalanceDeltas,
  transactionBalanceDeltas,
} from "@/lib/recomputeBalance";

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
  if (!isObjectId(id)) {
    return Response.json(
      { message: "Holding not found", type: "error", success: false },
      { status: 404 },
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
  const parsed = sellHoldingSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      {
        message: "Validation failed",
        type: "error",
        success: false,
        errors: parsed.error.flatten().fieldErrors,
      },
      { status: 422 },
    );
  }

  const { toAccountId, quantity, pricePerUnit, date } = parsed.data;

  try {
    await connectToDatabase();

    const { holding, realizedDelta } = await runInTransaction(async (session) => {
      const current = await Holding.findOne({ _id: id, userId }).session(
        session ?? null,
      );
      if (!current) {
        throw new TxAbort(404, {
          message: "Holding not found",
          type: "error",
          success: false,
        });
      }
      if (String(current.accountId) === toAccountId) {
        throw new TxAbort(400, {
          message: "Send the proceeds to a different account than the investment account.",
          type: "error",
          success: false,
        });
      }

      // realized P&L = (sellPrice − avgCost) × qty, against the average cost
      // of the row we're about to update (read in-session, CAS-guarded below)
      // — previously avgCost was read outside the transaction, so a buy
      // landing in between skewed the P&L.
      const next = applySell(current, quantity, pricePerUnit);
      if (!next) {
        throw new TxAbort(400, {
          message: `Cannot sell ${quantity}; only ${roundQuantity(current.quantity)} held`,
          type: "error",
          success: false,
        });
      }
      if (next.proceeds <= 0) {
        throw new TxAbort(422, {
          message: "Sale value must be at least 0.01",
          type: "error",
          success: false,
        });
      }

      const cashAccount = await Account.findOne({
        _id: toAccountId,
        userId,
        isDeleted: { $ne: true },
      })
        .select("_id type")
        .session(session ?? null);
      if (!cashAccount || cashAccount.type === "system") {
        throw new TxAbort(400, {
          message: "Destination account not found",
          type: "error",
          success: false,
        });
      }

      // Atomic, concurrency-safe position update: compare-and-set on the
      // quantity AND average cost we computed from, so two simultaneous sells
      // can't drive the position negative and a concurrent buy can't be
      // overwritten. A position that rounds to 0 at 6dp is closed — no float
      // dust left behind as an "active" holding.
      const updated = await Holding.findOneAndUpdate(
        {
          _id: current._id,
          userId,
          quantity: current.quantity,
          avgCostPrice: current.avgCostPrice,
        },
        {
          $set: {
            quantity: next.quantity,
            isActive: !next.closed,
            realizedPnL: roundMoney((current.realizedPnL ?? 0) + next.realizedDelta),
            currentPrice: roundUnitPrice(pricePerUnit),
            priceUpdatedAt: new Date(),
          },
        },
        { session, new: true },
      );
      if (!updated) {
        throw new TxAbort(409, {
          message: "Holding quantity changed — please retry the sale.",
          type: "error",
          success: false,
        });
      }

      const transfer = {
        type: "transfer" as const,
        amount: next.proceeds,
        fromAccountId: String(current.accountId),
        toAccountId,
      };
      await Transaction.create(
        [
          {
            ...transfer,
            userId,
            description: `Sell ${quantity} ${current.symbol || current.name}`,
            category: "Investment Sell",
            date: date ? new Date(date) : new Date(),
            holdingId: current._id,
          },
        ],
        { session },
      );

      await applyBalanceDeltas(transactionBalanceDeltas(transfer), userId, session);
      return { holding: updated, realizedDelta: next.realizedDelta };
    });

    const money = await userMoneyFormatter(userId);
    return Response.json({
      message:
        realizedDelta >= 0
          ? `Sold — realized gain ${money(realizedDelta)}`
          : `Sold — realized loss ${money(Math.abs(realizedDelta))}`,
      type: "success",
      success: true,
      data: { holding, realizedDelta },
    });
  } catch (error) {
    if (error instanceof TxAbort) return error.toResponse();
    if (error instanceof AccountUnavailableError) {
      return Response.json(
        {
          message: "Destination account not found",
          type: "error",
          success: false,
        },
        { status: 400 },
      );
    }
    console.error("POST /api/holdings/[id]/sell error:", error);
    return Response.json(
      { message: "Failed to record sell", type: "error", success: false },
      { status: 500 },
    );
  }
}
