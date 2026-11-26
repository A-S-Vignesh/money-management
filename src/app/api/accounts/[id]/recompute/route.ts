// app/api/accounts/[id]/recompute/route.ts
//
// POST → recompute one account's balance from its transactions.
// Use when a user notices their balance looks wrong, or after a manual fix.
import { connectToDatabase } from "@/lib/mongodb";
import Account from "@/models/Account";
import { recomputeAccountBalance } from "@/lib/recomputeBalance";
import { isObjectId } from "@/validations/common";
import { getUserId } from "@/lib/mobileAuth";
import { userMoneyFormatter } from "@/lib/moneyFormat";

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
  const notFound = () =>
    Response.json(
      { message: "Account not found", type: "error", success: false },
      { status: 404 },
    );
  if (!isObjectId(id)) return notFound();

  try {
    await connectToDatabase();

    // Authorize: user can only recompute their own accounts.
    const account = await Account.exists({ _id: id, userId });
    if (!account) {
      return notFound();
    }

    // userId-scoped again inside (derivation counts only this owner's rows,
    // matching the owner-scoped increments the write routes apply).
    const result = await recomputeAccountBalance(id, { userId });

    const money = await userMoneyFormatter(userId);
    return Response.json({
      message: result.updated
        ? `Balance corrected by ${result.drift >= 0 ? "+" : "−"}${money(Math.abs(result.drift))}`
        : "Balance is already correct",
      type: "success",
      success: true,
      data: result,
    });
  } catch (error) {
    console.error(`POST /api/accounts/${id}/recompute error:`, error);
    return Response.json(
      {
        message: "Failed to recompute balance",
        type: "error",
        success: false,
      },
      { status: 500 },
    );
  }
}
