import { after } from "next/server";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/mongodb";
import Goal from "@/models/Goal";
import Account from "@/models/Account";
import { createGoalSchema, isDeadlineAcceptable } from "@/validations/goal";
import { createNotification } from "@/lib/notifications";
import { userMoneyFormatter } from "@/lib/moneyFormat";
import { getUserId } from "@/lib/mobileAuth";
import { runInTransaction } from "@/lib/mongoTransaction";
import { roundMoney } from "@/lib/money";

const unauthorized = () =>
  Response.json(
    { message: "Unauthorized", type: "error", success: false },
    { status: 401 },
  );

// GET: /api/goals — with pagination + priority filter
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
      Math.max(1, parseInt(searchParams.get("limit") || "10", 10)),
    );
    const skip = (page - 1) * limit;

    // Cast userId to ObjectId here: `.aggregate()` does NOT auto-cast
    // strings the way `.find()` does, so without this $match silently
    // matches zero rows and the goals list comes back empty.
    const userObjectId = new mongoose.Types.ObjectId(String(userId));
    const query: Record<string, unknown> = { userId: userObjectId };

    const priorityFilter = searchParams.get("priority");
    if (priorityFilter && priorityFilter !== "all") {
      query.priority = priorityFilter;
    }

    // Enrich each goal with `saved` — the linked account's balance — so
    // the mobile/web goals list doesn't have to make N follow-up requests.
    const [goalsAgg, total] = await Promise.all([
      Goal.aggregate([
        { $match: query },
        { $sort: { createdAt: -1 } },
        { $skip: skip },
        { $limit: limit },
        {
          $lookup: {
            from: "accounts",
            localField: "accountId",
            foreignField: "_id",
            as: "_account",
            pipeline: [{ $project: { balance: 1 } }],
          },
        },
        {
          $addFields: {
            saved: { $ifNull: [{ $arrayElemAt: ["$_account.balance", 0] }, 0] },
          },
        },
        { $project: { _account: 0 } },
      ]),
      Goal.countDocuments(query),
    ]);

    return Response.json({
      message: "Goals fetched successfully",
      type: "success",
      success: true,
      data: goalsAgg,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error("Error fetching goals:", error);
    return Response.json(
      { message: "Failed to fetch goals", type: "error", success: false },
      { status: 500 },
    );
  }
}

// POST: /api/goals — atomic: create account + goal in one transaction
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

  const parsed = createGoalSchema.safeParse(body);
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

  const deadlineDate = new Date(parsed.data.deadline);
  if (!isDeadlineAcceptable(deadlineDate)) {
    return Response.json(
      {
        message: "Deadline cannot be before today",
        type: "warning",
        success: false,
      },
      { status: 400 },
    );
  }
  const target = roundMoney(parsed.data.target);

  try {
    await connectToDatabase();

    // Spec: Create account + goal atomically — a crash between the two can no
    // longer leave an orphan goal account.
    const newGoal = await runInTransaction(async (session) => {
      // Step 1: Create linked goal account
      const [newAccount] = await Account.create(
        [
          {
            userId: userId,
            name: parsed.data.name,
            type: "goal",
            balance: 0,
          },
        ],
        { session },
      );

      // Step 2: Create goal and link the new account
      const [goal] = await Goal.create(
        [
          {
            ...parsed.data,
            target,
            deadline: deadlineDate,
            userId: userId,
            accountId: newAccount._id,
          },
        ],
        { session },
      );
      return goal;
    });

    // Notification after the response, via after() so a serverless runtime
    // doesn't freeze it mid-flight (createNotification never throws).
    const deadlineStr = deadlineDate.toLocaleDateString("en-IN", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
    after(async () => {
      const money = await userMoneyFormatter(userId);
      await createNotification({
        userId: userId,
        type: "goal",
        title: `New Goal: ${parsed.data.name}`,
        message: `Target ${money(target)} by ${deadlineStr}`,
      });
    });

    return Response.json(
      {
        message: "Goal created successfully",
        type: "success",
        success: true,
        data: newGoal,
      },
      { status: 201 },
    );
  } catch (error) {
    console.error("Error creating goal:", error);
    return Response.json(
      { message: "Failed to create goal", type: "error", success: false },
      { status: 500 },
    );
  }
}
