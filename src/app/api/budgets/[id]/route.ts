import { connectToDatabase } from "@/lib/mongodb";
import Budget from "@/models/Budget";
import { updateBudgetSchema } from "@/validations/budget";
import { isObjectId } from "@/validations/common";
import { getUserId } from "@/lib/mobileAuth";
import { getPeriodRange } from "@/utils/getBudgetPeriod";
import { roundMoney } from "@/lib/money";

const unauthorized = () =>
  Response.json(
    { message: "Unauthorized", type: "error", success: false },
    { status: 401 },
  );

const notFound = () =>
  Response.json(
    { message: "Budget not found", type: "error", success: false },
    { status: 404 },
  );

// ✅ GET: Fetch single budget by ID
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
    const budget = await Budget.findOne({ _id: id, userId: userId });

    if (!budget) {
      return notFound();
    }

    return Response.json(
      {
        message: "Budget fetched successfully",
        type: "success",
        success: true,
        data: budget,
      },
      { status: 200 },
    );
  } catch (error) {
    console.error("GET /api/budget/:id error:", error);
    return Response.json(
      { message: "Failed to fetch budget", type: "error", success: false },
      { status: 500 },
    );
  }
}

// ✅ PUT: Update budget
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

  // Validate with Zod
  const parsed = updateBudgetSchema.safeParse(body);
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

  // The window is never taken from the client. POST already derives it from
  // `period`; PUT used to store client startDate/endDate verbatim whenever
  // `period` was absent — an arbitrary (even inverted) window that skews
  // "spent" and the threshold alerts. Now: period sent → re-derive the window
  // (also rolls a stale budget onto the current period); period absent → the
  // stored window is left as is.
  const { startDate: _clientStart, endDate: _clientEnd, ...fields } = parsed.data;
  const updates: Record<string, unknown> = { ...fields };
  if (fields.allocated !== undefined) {
    updates.allocated = roundMoney(fields.allocated);
  }
  if (fields.period) {
    const { startDate, endDate } = getPeriodRange(fields.period);
    updates.startDate = startDate;
    updates.endDate = endDate;
  }

  try {
    await connectToDatabase();

    // Single owner-scoped write (no separate existence read to race).
    const updated = await Budget.findOneAndUpdate(
      { _id: id, userId: userId },
      { $set: updates },
      { new: true, runValidators: true },
    );

    if (!updated) {
      return notFound();
    }

    return Response.json(
      {
        message: "Budget updated successfully",
        type: "success",
        success: true,
        data: updated,
      },
      { status: 200 },
    );
  } catch (error) {
    console.error("PUT /api/budget/:id error:", error);
    return Response.json(
      { message: "Failed to update budget", type: "error", success: false },
      { status: 500 },
    );
  }
}

// ✅ DELETE: Remove budget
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

    const { deletedCount } = await Budget.deleteOne({ _id: id, userId: userId });
    if (deletedCount === 0) {
      return notFound();
    }

    return Response.json(
      {
        message: "Budget deleted successfully",
        type: "success",
        success: true,
        data: { id },
      },
      { status: 200 },
    );
  } catch (error) {
    console.error("DELETE /api/budget/:id error:", error);
    return Response.json(
      { message: "Failed to delete budget", type: "error", success: false },
      { status: 500 },
    );
  }
}
