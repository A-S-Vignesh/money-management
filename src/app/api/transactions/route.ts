import { after } from "next/server";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/mongodb";
import Transaction from "@/models/Transaction";
import { getUserId } from "@/lib/mobileAuth";
import Budget from "@/models/Budget";
import { createTransactionSchema } from "@/validations/transaction";
import { isObjectId, isValidDateString } from "@/validations/common";
import { createNotification } from "@/lib/notifications";
import { runInTransaction } from "@/lib/mongoTransaction";
import { roundMoney } from "@/lib/money";
import { userMoneyFormatter } from "@/lib/moneyFormat";
import {
  AccountUnavailableError,
  applyBalanceDeltas,
  syncGoalCompletion,
  transactionBalanceDeltas,
} from "@/lib/recomputeBalance";
import {
  budgetUnionWindow,
  getBudgetAlerts,
} from "@/utils/budgetThreshold";

const unauthorized = () =>
  Response.json(
    { success: false, type: "error", message: "Unauthorized" },
    { status: 401 },
  );

const badRequest = (message: string) =>
  Response.json({ success: false, type: "error", message }, { status: 400 });

export async function GET(req: Request) {
  const userId = await getUserId(req);

  if (!userId) {
    return unauthorized();
  }

  try {
    await connectToDatabase();

    const { searchParams } = new URL(req.url);
    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10));
    const limit = Math.min(
      100,
      Math.max(1, parseInt(searchParams.get("limit") || "7", 10)),
    );
    const skip = (page - 1) * limit;

    // Build filter query
    const query: Record<string, unknown> = { userId };
    const andConditions: Record<string, unknown>[] = [];

    // Type filter
    const typeFilter = searchParams.get("type");
    if (typeFilter && typeFilter !== "all") {
      query.type = typeFilter;
    }

    // Search filter (description or category). Escape regex metacharacters and
    // cap length so a crafted value can't cause ReDoS or a 500 from an invalid
    // pattern — the input is treated as a literal substring, case-insensitive.
    const search = searchParams.get("search");
    if (search) {
      const safe = search
        .slice(0, 100)
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      andConditions.push({
        $or: [
          { description: { $regex: safe, $options: "i" } },
          { category: { $regex: safe, $options: "i" } },
        ],
      });
    }

    // Account filter. A malformed id would otherwise 500 on ObjectId cast.
    const accountFilter = searchParams.get("account");
    if (accountFilter && accountFilter !== "all") {
      if (!isObjectId(accountFilter)) return badRequest("Invalid account filter");
      andConditions.push({
        $or: [{ fromAccountId: accountFilter }, { toAccountId: accountFilter }],
      });
    }

    // Combine $and conditions (fixes Bug #5: $or collision)
    if (andConditions.length > 0) {
      query.$and = andConditions;
    }

    // Date range filter (validated: `new Date("junk")` used to 500 on cast)
    const startDate = searchParams.get("startDate");
    const endDate = searchParams.get("endDate");
    if (
      (startDate && !isValidDateString(startDate)) ||
      (endDate && !isValidDateString(endDate))
    ) {
      return badRequest("Invalid date filter");
    }
    if (startDate && endDate) {
      const end = new Date(endDate);
      end.setDate(end.getDate() + 1); // Include end date
      query.date = { $gte: new Date(startDate), $lt: end };
    } else if (startDate) {
      query.date = { $gte: new Date(startDate) };
    } else if (endDate) {
      const end = new Date(endDate);
      end.setDate(end.getDate() + 1);
      query.date = { $lt: end };
    }

    // Fix Bug #7: Use ObjectId for aggregation $match
    const userObjectId = new mongoose.Types.ObjectId(userId);

    // Run paginated query + count + summary in parallel
    const [transactions, total, summaryResult] = await Promise.all([
      Transaction.find(query)
        .sort({ date: -1, updatedAt: -1 })
        .skip(skip)
        .limit(limit),
      Transaction.countDocuments(query),
      Transaction.aggregate([
        { $match: { userId: userObjectId } },
        {
          $group: {
            _id: null,
            totalIncome: {
              $sum: { $cond: [{ $eq: ["$type", "income"] }, "$amount", 0] },
            },
            totalExpense: {
              $sum: { $cond: [{ $eq: ["$type", "expense"] }, "$amount", 0] },
            },
          },
        },
      ]),
    ]);

    const summary = summaryResult[0] || {
      totalIncome: 0,
      totalExpense: 0,
    };

    return Response.json({
      message: "Transactions fetched successfully",
      type: "success",
      success: true,
      data: transactions,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
      summary: {
        totalIncome: roundMoney(summary.totalIncome),
        totalExpense: roundMoney(summary.totalExpense),
        netFlow: roundMoney(summary.totalIncome - summary.totalExpense),
      },
    });
  } catch (error) {
    console.error("GET /api/transactions error:", error);
    return Response.json(
      { message: "Failed to fetch transactions", type: "error", success: false },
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
    return badRequest("Request body must be valid JSON");
  }

  // Validate with Zod
  const parsed = createTransactionSchema.safeParse(body);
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

  const data = parsed.data;

  // Business validation
  if (data.type === "transfer" && data.fromAccountId === data.toAccountId) {
    return Response.json(
      {
        message: "From and To accounts must be different for transfers",
        type: "warning",
        success: false,
      },
      { status: 400 },
    );
  }

  // Store only the side(s) this type moves money on — an ignored
  // `fromAccountId` on an income would otherwise list the row under an
  // account it never touched.
  const doc = {
    userId,
    type: data.type,
    description: data.description,
    category: data.category,
    amount: roundMoney(data.amount),
    date: new Date(data.date),
    fromAccountId: data.type === "income" ? null : data.fromAccountId,
    toAccountId: data.type === "expense" ? null : data.toAccountId,
  };

  try {
    await connectToDatabase();

    const newTransaction = await runInTransaction(async (session) => {
      // Balances first: applyBalanceDeltas only matches accounts that are
      // THIS user's and active (closing a cross-tenant IDOR and the race with
      // a concurrent account delete) and throws otherwise, rolling back.
      await applyBalanceDeltas(transactionBalanceDeltas(doc), userId, session);
      const [created] = await Transaction.create([doc], { session });
      return created;
    });

    // Side effects run after the response but are registered with after()
    // so a serverless runtime keeps the function alive until they finish
    // (a bare un-awaited promise can be frozen mid-flight). Never inside the
    // transaction callback: it can be retried, and notifications aren't
    // idempotent.
    after(() => runPostCreateSideEffects(userId, doc));

    return Response.json(
      {
        message: "Transaction Created Successfully",
        type: "success",
        success: true,
        data: newTransaction,
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof AccountUnavailableError) {
      return Response.json(
        {
          message:
            "One or more selected accounts are no longer available. Please select a different account.",
          type: "error",
          success: false,
        },
        { status: 400 },
      );
    }
    console.error("POST /api/transactions error:", error);
    return Response.json(
      { message: "Failed to create transaction", type: "error", success: false },
      { status: 500 },
    );
  }
}

// ── Post-commit notifications / goal sync ────────────────────────────────
async function runPostCreateSideEffects(
  userId: string,
  tx: {
    type: string;
    amount: number;
    category: string;
    description: string;
    fromAccountId: string | null;
    toAccountId: string | null;
  },
): Promise<void> {
  const { type, amount, category, description } = tx;
  const tasks: Promise<unknown>[] = [];
  const money = await userMoneyFormatter(userId);

  // 1. Transaction notification
  const typeLabel =
    type === "income" ? "Income" : type === "expense" ? "Expense" : "Transfer";
  const txDescription = description ? ` ("${description}")` : "";
  tasks.push(
    createNotification({
      userId,
      type: "transaction",
      title: `${typeLabel}: ${money(amount)}`,
      message: `${typeLabel} of ${money(amount)}${category ? ` in ${category}` : ""}${txDescription}`,
    }),
  );

  // 2. Budget threshold check (only for expenses).
  // Batched: one fetch covering the union of all active budget windows,
  // then a pure in-memory roll-up per budget. Avoids the previous
  // N+1 aggregation loop that ran one $group per budget.
  if (type === "expense" && category) {
    tasks.push(checkBudgetAlerts(userId, category, money));
  }

  // 3. Goal completion sync — runs for every account this transaction
  // touched, so a transfer OUT of a goal can also un-complete it.
  for (const accId of [tx.fromAccountId, tx.toAccountId]) {
    if (!accId) continue;
    tasks.push(
      (async () => {
        const result = await syncGoalCompletion(accId);
        if (result.changed && result.isNowComplete) {
          await createNotification({
            userId,
            type: "goal",
            title: `🎉 Goal Completed: ${result.goalName}`,
            message: `You've reached your target!`,
          });
        }
      })(),
    );
  }

  const results = await Promise.allSettled(tasks);
  for (const r of results) {
    if (r.status === "rejected") {
      console.error("POST /api/transactions side effect failed:", r.reason);
    }
  }
}

async function checkBudgetAlerts(
  userId: string,
  category: string,
  money: (amount: number) => string,
) {
  const now = new Date();
  const budgets = await Budget.find({
    userId,
    category,
    startDate: { $lte: now },
    endDate: { $gte: now },
  })
    .select("_id name allocated startDate endDate")
    .lean();

  const window = budgetUnionWindow(budgets);
  if (!window) return;

  const txns = await Transaction.find({
    userId: new mongoose.Types.ObjectId(userId),
    type: "expense",
    category,
    date: { $gte: window.start, $lte: window.end },
  })
    .select("date amount")
    .lean();

  const alerts = getBudgetAlerts(budgets, txns);
  for (const a of alerts) {
    const allocatedFmt = money(a.allocated);
    const spentFmt = money(roundMoney(a.spent));
    // budgetId lets a mobile push tap deep-link straight to this budget.
    const data = { budgetId: String(a.budgetId) };
    if (a.level === "exceeded") {
      await createNotification({
        userId,
        type: "budget",
        title: `Budget Exceeded: ${a.name}`,
        message: `You've spent ${spentFmt} of ${allocatedFmt} (${a.pct}%) on ${category}`,
        data,
      });
    } else {
      await createNotification({
        userId,
        type: "budget",
        title: `Budget Warning: ${a.name}`,
        message: `You've used ${a.pct}% of your ${category} budget (${spentFmt} / ${allocatedFmt})`,
        data,
      });
    }
  }
}
