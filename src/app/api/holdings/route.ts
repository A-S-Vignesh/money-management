// app/api/holdings/route.ts
//
// GET  → list user's holdings (active by default; pass ?includeInactive=1 to include sold)
// POST → create a new holding AND record the initial buy as a linked transaction.
//        Money flows: fromAccountId (cash) → accountId (investment account).
import { connectToDatabase } from "@/lib/mongodb";
import Holding from "@/models/Holding";
import Account from "@/models/Account";
import Transaction from "@/models/Transaction";
import { createHoldingSchema } from "@/validations/holding";
import { getUserId } from "@/lib/mobileAuth";
import { runInTransaction, TxAbort } from "@/lib/mongoTransaction";
import { applyBuy } from "@/lib/money";
import {
  AccountUnavailableError,
  applyBalanceDeltas,
  transactionBalanceDeltas,
} from "@/lib/recomputeBalance";

const unauthorized = () =>
  Response.json(
    { message: "Unauthorized", type: "error", success: false },
    { status: 401 },
  );

export async function GET(req: Request) {
  const userId = await getUserId(req);
  if (!userId) {
    return unauthorized();
  }

  try {
    await connectToDatabase();

    const { searchParams } = new URL(req.url);
    const includeInactive = searchParams.get("includeInactive") === "1";

    const query: Record<string, unknown> = { userId };
    if (!includeInactive) query.isActive = true;

    // Safety cap so a pathological account can't return an unbounded payload.
    // 500 is far above any realistic holdings count for one user.
    const holdings = await Holding.find(query)
      .sort({ updatedAt: -1 })
      .limit(500)
      .populate("accountId", "name type")
      .lean();

    return Response.json({
      message: "Holdings fetched",
      type: "success",
      success: true,
      data: holdings,
    });
  } catch (error) {
    console.error("GET /api/holdings error:", error);
    return Response.json(
      { message: "Failed to fetch holdings", type: "error", success: false },
      { status: 500 },
    );
  }
}

export async function POST(req: Request) {
  const userId = await getUserId(req);
  if (!userId) {
    return unauthorized();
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
  const parsed = createHoldingSchema.safeParse(body);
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

  const {
    accountId,
    fromAccountId,
    name,
    type,
    symbol,
    quantity,
    pricePerUnit,
    date,
    maturityDate,
    interestRate,
    notes,
  } = parsed.data;

  // An opening position is a buy into an empty one: same rounding rules
  // (6dp qty, 4dp avg cost, 2dp cash) as /buy.
  const opening = applyBuy({ quantity: 0, avgCostPrice: 0 }, quantity, pricePerUnit);
  if (opening.totalCost <= 0) {
    return Response.json(
      {
        message: "Total value must be at least 0.01",
        type: "error",
        success: false,
      },
      { status: 422 },
    );
  }

  try {
    await connectToDatabase();

    const holding = await runInTransaction(async (session) => {
      // ── Resolve investment account ──
      // If the client passed an `accountId`, require it to be a valid
      // investment-type account for this user. If not, auto-find any
      // existing investment account; if there isn't one, auto-create a
      // default "Brokerage" account. This mirrors how /api/goals creates
      // a dedicated account for each new goal — a first-time user can
      // add an investment without manually setting up a broker first.
      let investAccount = accountId
        ? await Account.findOne({
            _id: accountId,
            userId,
            type: "investment",
            isDeleted: { $ne: true },
          }).session(session ?? null)
        : await Account.findOne({
            userId,
            type: "investment",
            isDeleted: { $ne: true },
          }).session(session ?? null);
      if (!investAccount && accountId) {
        throw new TxAbort(400, {
          message: "Investment account not found.",
          type: "error",
          success: false,
        });
      }
      if (!investAccount) {
        [investAccount] = await Account.create(
          [{ userId, name: "Brokerage", type: "investment", balance: 0 }],
          { session },
        );
      }
      const investmentAccountId = investAccount._id;

      if (String(investmentAccountId) === fromAccountId) {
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

      // 1. Create the holding
      const [created] = await Holding.create(
        [
          {
            userId,
            accountId: investmentAccountId,
            name,
            type,
            symbol: symbol || null,
            quantity: opening.quantity,
            avgCostPrice: opening.avgCostPrice,
            currentPrice: opening.avgCostPrice, // assume cost = current at creation
            priceUpdatedAt: new Date(),
            realizedPnL: 0,
            maturityDate: maturityDate ? new Date(maturityDate) : null,
            interestRate: interestRate ?? null,
            notes: notes || null,
            isActive: true,
          },
        ],
        { session },
      );

      // 2. Linked transfer transaction: cash → investment account
      const transfer = {
        type: "transfer" as const,
        amount: opening.totalCost,
        fromAccountId,
        toAccountId: String(investmentAccountId),
      };
      await Transaction.create(
        [
          {
            ...transfer,
            userId,
            description: `Buy ${opening.quantity} ${symbol || name}`,
            category: "Investment Buy",
            date: date ? new Date(date) : new Date(),
            holdingId: created._id,
          },
        ],
        { session },
      );

      // 3. Apply balance changes (rounded, owner-scoped, active-only)
      await applyBalanceDeltas(transactionBalanceDeltas(transfer), userId, session);

      return created;
    });

    return Response.json(
      {
        message: "Holding created successfully",
        type: "success",
        success: true,
        data: holding,
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof TxAbort) return error.toResponse();
    if (error instanceof AccountUnavailableError) {
      return Response.json(
        { message: "Source account not found", type: "error", success: false },
        { status: 400 },
      );
    }
    console.error("POST /api/holdings error:", error);
    return Response.json(
      { message: "Failed to create holding", type: "error", success: false },
      { status: 500 },
    );
  }
}
