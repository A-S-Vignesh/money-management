import { after } from "next/server";
import { connectToDatabase } from "@/lib/mongodb";
import Goal from "@/models/Goal";
import Account from "@/models/Account";
import { isDeadlineAcceptable, updateGoalSchema } from "@/validations/goal";
import { isObjectId } from "@/validations/common";
import { getUserId } from "@/lib/mobileAuth";
import { runInTransaction, TxAbort } from "@/lib/mongoTransaction";
import { userMoneyFormatter } from "@/lib/moneyFormat";
import { roundMoney } from "@/lib/money";
import {
  checkAccountDeletable,
  deriveAccountBalance,
  syncGoalCompletion,
} from "@/lib/recomputeBalance";

const unauthorized = () =>
  Response.json(
    { message: "Unauthorized", type: "error", success: false },
    { status: 401 },
  );

const NOT_FOUND = {
  message: "Goal not found",
  type: "error",
  success: false,
} as const;
const notFound = () => Response.json(NOT_FOUND, { status: 404 });

// Calendar-day equality (deadlines are date-only in practice).
const sameDay = (a: Date, b: Date) =>
  a.toISOString().slice(0, 10) === b.toISOString().slice(0, 10);

// GET: /api/goals/:id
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
    const goal = await Goal.findOne({
      _id: id,
      userId: userId,
    }).lean();

    if (!goal) {
      return notFound();
    }

    // Enrich with `saved` (linked-account balance) so the goal detail
    // screen can render progress without a second round-trip.
    const account = await Account.findOne({ _id: goal.accountId, userId })
      .select("balance")
      .lean();
    const enriched = { ...goal, saved: account?.balance ?? 0 };

    return Response.json({
      message: "Goal fetched successfully",
      type: "success",
      success: true,
      data: enriched,
    });
  } catch (error) {
    console.error("GET goal error:", error);
    return Response.json(
      { message: "Failed to fetch goal", type: "error", success: false },
      { status: 500 },
    );
  }
}

// PUT: /api/goals/:id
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
      { message: "Request body must be valid JSON", type: "error", success: false },
      { status: 400 },
    );
  }

  const parsed = updateGoalSchema.safeParse(body);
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

    const existing = await Goal.findOne({ _id: id, userId }).select(
      "deadline target accountId",
    );
    if (!existing) {
      return notFound();
    }

    const updates: Record<string, unknown> = { ...parsed.data };
    if (parsed.data.target !== undefined) {
      updates.target = roundMoney(parsed.data.target);
    }
    if (parsed.data.deadline) {
      const deadlineDate = new Date(parsed.data.deadline);
      // Only a CHANGED deadline must not be in the past. Clients send the full
      // form on every edit, so re-checking an unchanged (now overdue) deadline
      // made an overdue goal impossible to rename.
      const changed = !existing.deadline || !sameDay(existing.deadline, deadlineDate);
      if (changed && !isDeadlineAcceptable(deadlineDate)) {
        return Response.json(
          {
            message: "Deadline cannot be before today",
            type: "warning",
            success: false,
          },
          { status: 400 },
        );
      }
      updates.deadline = deadlineDate;
    }

    const updated = await Goal.findOneAndUpdate(
      { _id: id, userId: userId },
      { $set: updates },
      { new: true },
    );

    if (!updated) {
      return notFound();
    }

    // A new target can flip completion either way (same sync as after a
    // transaction); after() keeps it alive past the response.
    if (
      updates.target !== undefined &&
      updates.target !== roundMoney(existing.target)
    ) {
      after(async () => {
        try {
          await syncGoalCompletion(updated.accountId);
        } catch (err) {
          console.error("Goal completion sync failed:", err);
        }
      });
    }

    return Response.json({
      message: "Goal updated successfully",
      type: "success",
      success: true,
      data: updated,
    });
  } catch (error) {
    console.error("PUT goal error:", error);
    return Response.json(
      { message: "Failed to update goal", type: "error", success: false },
      { status: 500 },
    );
  }
}

// DELETE: /api/goals/:id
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

    // Spec: Atomic delete — soft-delete the goal account, hard-delete only the
    // Goal doc. Transactions are permanent history — DO NOT delete them. Like
    // account deletion, no other account's balance is touched.
    await runInTransaction(async (session) => {
      const goal = await Goal.findOne({ _id: id, userId }).session(
        session ?? null,
      );
      if (!goal) throw new TxAbort(404, NOT_FOUND);

      // Get associated goal account
      const account = await Account.findOne({
        _id: goal.accountId,
        userId,
      }).session(session ?? null);

      if (account && !account.isDeleted) {
        // Spec: Block deletion while the goal account still holds money (in
        // either direction, by cache or ledger, float-noise tolerant).
        const derived = await deriveAccountBalance(account._id, {
          userId,
          session,
        });
        const check = checkAccountDeletable(account.balance ?? 0, derived);
        if (!check.ok) {
          const formatted = (await userMoneyFormatter(userId))(
            Math.abs(check.outstanding),
          );
          throw new TxAbort(400, {
            message: `This goal has ${formatted} saved. Transfer it to another account first.`,
            type: "warning",
            success: false,
          });
        }

        // Spec: Soft-delete the goal account (CAS on the balance judged zero;
        // pin the cache to exactly 0).
        const res = await Account.updateOne(
          {
            _id: account._id,
            userId,
            isDeleted: { $ne: true },
            balance: account.balance,
          },
          { $set: { isDeleted: true, deletedAt: new Date(), balance: 0 } },
          { session },
        );
        if (res.matchedCount !== 1) {
          throw new TxAbort(409, {
            message: "This goal just changed. Refresh and try again.",
            type: "error",
            success: false,
          });
        }
      }

      // Hard-delete the Goal document only
      await Goal.deleteOne({ _id: goal._id, userId }, { session });
    });

    return Response.json({
      message: "Goal deleted successfully",
      type: "success",
      success: true,
    });
  } catch (error) {
    if (error instanceof TxAbort) return error.toResponse();
    console.error("DELETE goal error:", error);
    return Response.json(
      { message: "Failed to delete goal", type: "error", success: false },
      { status: 500 },
    );
  }
}
