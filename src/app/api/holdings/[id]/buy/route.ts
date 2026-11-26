// app/api/holdings/[id]/buy/route.ts
//
// POST → add quantity to an existing holding. Recomputes weighted average
//        cost basis and creates a linked transfer transaction.
import { connectToDatabase } from "@/lib/mongodb";
import Holding from "@/models/Holding";
import Account from "@/models/Account";
import Transaction from "@/models/Transaction";
import { buyHoldingSchema } from "@/validations/holding";
import { isObjectId } from "@/validations/common";
import { getUserId } from "@/lib/mobileAuth";
import { runInTransaction, TxAbort } from "@/lib/mongoTransaction";
import { applyBuy, roundUnitPrice } from "@/lib/money";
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
  const parsed = buyHoldingSchema.safeParse(body);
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

  const { fromAccountId, quantity, pricePerUnit, date } = parsed.data;

  try {
    await connectToDatabase();

    const holding = await runInTransaction(async (session) => {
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
      if (String(current.accountId) === fromAccountId) {
        throw new TxAbort(400, {
          message: "Pay from a different account than the investment account.",
          type: "error",
          success: false,
        });
      }

      const cashAccount = await Account.findOne({
        _id: fromAccountId,
        userId,
        isDeleted: { $ne: true },
      })
        .select("_id type")
        .session(session ?? null);
      if (!cashAccount || cashAccount.type === "system") {
        throw new TxAbort(400, {
          message: "Source account not found",
          type: "error",
          success: false,
        });
      }

      // Weighted average cost basis (lib/money applyBuy):
      //   newAvg = (oldQty × oldAvg + buyQty × buyPrice) / (oldQty + buyQty)
      const next = applyBuy(current, quantity, pricePerUnit);
      if (next.totalCost <= 0) {
        throw new TxAbort(422, {
          message: "Total value must be at least 0.01",
          type: "error",
          success: false,
        });
      }

      // Compare-and-set on the exact position the new average was computed
      // from. The old read-modify-save() let two concurrent buys both start
      // from the same quantity, so one buy's units vanished. In a transaction
      // the loser hits a write conflict and is retried from a fresh read; on
      // a standalone dev mongod the CAS misses and we ask for a retry.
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
            avgCostPrice: next.avgCostPrice,
            // If the holding had been fully sold and we're buying back,
            // reactivate it.
            isActive: true,
            // Refresh current price to the latest buy price unless the user
            // updates it later.
            currentPrice: roundUnitPrice(pricePerUnit),
            priceUpdatedAt: new Date(),
          },
        },
        { session, new: true },
      );
      if (!updated) {
        throw new TxAbort(409, {
          message: "This holding was just updated — please retry the purchase.",
          type: "error",
          success: false,
        });
      }

      const transfer = {
        type: "transfer" as const,
        amount: next.totalCost,
        fromAccountId,
        toAccountId: String(current.accountId),
      };
      await Transaction.create(
        [
          {
            ...transfer,
            userId,
            description: `Buy ${quantity} ${current.symbol || current.name}`,
            category: "Investment Buy",
            date: date ? new Date(date) : new Date(),
            holdingId: current._id,
          },
        ],
        { session },
      );

      await applyBalanceDeltas(transactionBalanceDeltas(transfer), userId, session);
      return updated;
    });

    return Response.json({
      message: "Buy recorded",
      type: "success",
      success: true,
      data: holding,
    });
  } catch (error) {
    if (error instanceof TxAbort) return error.toResponse();
    if (error instanceof AccountUnavailableError) {
      return Response.json(
        { message: "Source account not found", type: "error", success: false },
        { status: 400 },
      );
    }
    console.error("POST /api/holdings/[id]/buy error:", error);
    return Response.json(
      { message: "Failed to record buy", type: "error", success: false },
      { status: 500 },
    );
  }
}
