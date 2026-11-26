// app/api/accounts/[id]/route.ts
import { connectToDatabase } from "@/lib/mongodb";
import Account from "@/models/Account";
import { updateAccountSchema } from "@/validations/account";
import { isObjectId } from "@/validations/common";
import { deriveAccountNumberFields } from "@/lib/crypto";
import { getUserId } from "@/lib/mobileAuth";
import { runInTransaction, TxAbort } from "@/lib/mongoTransaction";
import { userMoneyFormatter } from "@/lib/moneyFormat";
import {
  checkAccountDeletable,
  deriveAccountBalance,
} from "@/lib/recomputeBalance";

const unauthorized = () =>
  Response.json(
    { message: "Unauthorized", type: "error", success: false },
    { status: 401 },
  );

const NOT_FOUND = {
  message: "Account not found",
  type: "error",
  success: false,
} as const;
const notFound = () => Response.json(NOT_FOUND, { status: 404 });

// ------------------ GET ------------------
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
    const account = await Account.findOne({ _id: id, userId });
    if (!account) {
      return notFound();
    }

    return Response.json(
      {
        message: "Account fetched successfully",
        type: "success",
        success: true,
        data: account,
      },
      { status: 200 },
    );
  } catch (error) {
    console.error("GET /api/accounts error:", error);
    return Response.json(
      { message: "Failed to fetch account", type: "error", success: false },
      { status: 500 },
    );
  }
}

// ------------------ PUT ------------------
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

  try {
    await connectToDatabase();

    const account = await Account.findOne({ _id: id, userId }).select("type");
    if (!account) {
      return notFound();
    }

    if (account.type === "system") {
      return Response.json(
        { message: "Cannot edit system accounts", type: "warning", success: false },
        { status: 403 },
      );
    }

    if (account.type === "goal" || account.type === "investment") {
      return Response.json(
        {
          message: `Cannot edit ${account.type} accounts here`,
          type: "warning",
          success: false,
        },
        { status: 403 },
      );
    }

    // Validate with Zod
    const parsed = updateAccountSchema.safeParse(body);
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

    // Spec: Balance is derived from transactions — never allow direct edits.
    // Strip balance even if somehow sent in the request body.
    const { balance: _ignored, accountNumber, ...safeUpdate } =
      parsed.data as Record<string, unknown>;

    // If a (new) account number was supplied, re-derive the stored forms. An
    // empty string clears it. Omitted → leave whatever's already stored.
    if (typeof accountNumber === "string") {
      if (accountNumber.trim() === "") {
        // Mongoose ignores `undefined` in an update, so clear with `null`.
        Object.assign(safeUpdate, {
          accountNumberLast4: null,
          accountNumberHash: null,
          accountNumberEnc: null,
        });
      } else {
        Object.assign(safeUpdate, deriveAccountNumberFields(accountNumber));
      }
    }

    // Scope the write to { _id, userId } as defense-in-depth — even though
    // ownership was already checked above, this guarantees the update can never
    // touch another user's account. The schema toJSON strip keeps the returned
    // document free of the account-number hash/ciphertext.
    const updated = await Account.findOneAndUpdate({ _id: id, userId }, safeUpdate, {
      new: true,
    });

    return Response.json(
      {
        message: "Account updated successfully",
        type: "success",
        success: true,
        data: updated,
      },
      { status: 200 },
    );
  } catch (error) {
    console.error("PUT /api/accounts error:", error);
    return Response.json(
      { message: "Failed to update account", type: "error", success: false },
      { status: 500 },
    );
  }
}

// ------------------ DELETE ------------------
//
// Soft-delete only. Transactions are permanent history and stay pointing at
// this account; NO other account's balance is touched. That is what keeps
// `balance === deriveAccountBalance()` true for every remaining account — see
// checkAccountDeletable() in lib/recomputeBalance.ts for why the old
// "reverse the counterparty side of transfers" step created money.
export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const userId = await getUserId(req);

  if (!userId) {
    return unauthorized();
  }
  if (!isObjectId(id)) return notFound();

  try {
    await connectToDatabase();

    await runInTransaction(async (session) => {
      const account = await Account.findOne({ _id: id, userId }).session(
        session ?? null,
      );

      if (!account) throw new TxAbort(404, NOT_FOUND);
      // Idempotent: a double tap / retry of an already-deleted account is a
      // no-op success rather than an error toast.
      if (account.isDeleted) return;

      if (account.type === "system") {
        throw new TxAbort(403, {
          message: "Cannot delete system accounts",
          type: "warning",
          success: false,
        });
      }

      if (account.type === "goal" || account.type === "investment") {
        throw new TxAbort(403, {
          message: `Cannot delete ${account.type} accounts here`,
          type: "warning",
          success: false,
        });
      }

      // Spec: block deletion while the account holds money — judged by the
      // cached balance AND the ledger (float-noise tolerant), so a drifted
      // cache can't hide funds that would vanish with the account.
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
          message: `This account has a balance of ${formatted}. Transfer or withdraw all funds before deleting.`,
          type: "warning",
          success: false,
        });
      }

      // Compare-and-set on the balance we just judged to be zero: a
      // concurrent transaction crediting this account either conflicts
      // (retried, then blocked above) or makes this match nothing. Pinning
      // the cache to exactly 0 also drops any sub-paisa float residue.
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
          message: "This account just changed. Refresh and try again.",
          type: "error",
          success: false,
        });
      }
    });

    return Response.json(
      {
        message: "Account deleted successfully",
        type: "success",
        success: true,
      },
      { status: 200 },
    );
  } catch (error) {
    if (error instanceof TxAbort) return error.toResponse();
    console.error("DELETE /api/accounts error:", error);
    return Response.json(
      { message: "Failed to delete account", type: "error", success: false },
      { status: 500 },
    );
  }
}
