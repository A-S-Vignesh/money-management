import crypto from "node:crypto";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/mongodb";
import Budget from "@/models/Budget";
import Goal from "@/models/Goal";
import Account from "@/models/Account";
import Transaction from "@/models/Transaction";
import Notification from "@/models/Notification";
import User from "@/models/User";
import { createNotification } from "@/lib/notifications";
// Each user's own currency/locale (User.currency / User.locale), cached.
import { moneyFormatter } from "@/lib/moneyFormat";

// Vercel Cron invokes this once a day; give the sweep a full minute.
export const maxDuration = 60;
export const dynamic = "force-dynamic";

// Users are processed in pages so each page is a fixed number of queries
// (5) regardless of how many budgets/goals/accounts they hold — the old
// loop issued several queries PER USER (and one per goal).
const USER_PAGE_SIZE = 200;
// Notifications (DB write + web/Expo push, each push capped at 5s) are
// created with bounded parallelism so one slow push service can't serialise
// the whole run past maxDuration.
const CREATE_CONCURRENCY = 8;
const DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000;

type ObjectId = mongoose.Types.ObjectId;

// Fail CLOSED, in constant time. Both sides are hashed first so the compare
// is always over equal-length buffers (timingSafeEqual throws otherwise, and
// a length check would leak the secret's length).
function isAuthorized(authHeader: string | null): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || !authHeader) return false;
  const digest = (s: string) => crypto.createHash("sha256").update(s).digest();
  return crypto.timingSafeEqual(digest(authHeader), digest(`Bearer ${secret}`));
}

interface PendingNotification {
  userId: string;
  type: "budget" | "goal" | "system";
  title: string;
  message: string;
  data?: Record<string, string>;
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<unknown>,
) {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await worker(item);
    }
  });
  await Promise.all(runners);
}

interface BudgetWithSpent {
  _id: ObjectId;
  userId: ObjectId;
  name: string;
  category: string;
  allocated: number;
  spent: number;
}

/**
 * GET /api/cron/notifications
 *
 * Scheduled notification check. Scans every user who has notifications
 * enabled (User.notifications !== false) for:
 * 1. Budget warnings (≥80%) and exceeded (≥100%)
 * 2. Goal deadline approaching (within 7 days)
 * 3. Overdrawn accounts (balance < 0)
 *
 * Protected by CRON_SECRET (Authorization: Bearer <secret>), which Vercel
 * Cron sends automatically when the env var is set.
 */
export async function GET(req: Request) {
  if (!isAuthorized(req.headers.get("authorization"))) {
    return Response.json(
      { message: "Unauthorized", type: "error", success: false },
      { status: 401 },
    );
  }

  try {
    await connectToDatabase();

    const now = new Date();
    const sevenDaysFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const dedupeSince = new Date(now.getTime() - DEDUPE_WINDOW_MS);

    let totalNotifications = 0;
    let usersChecked = 0;
    let lastId: ObjectId | null = null;

    // Keyset pagination over users (stable under concurrent sign-ups).
    for (;;) {
      const users: {
        _id: ObjectId;
        currency?: string;
        locale?: string;
      }[] = await User.find(
        {
          notifications: { $ne: false },
          ...(lastId ? { _id: { $gt: lastId } } : {}),
        },
        { _id: 1, currency: 1, locale: 1 },
      )
        .sort({ _id: 1 })
        .limit(USER_PAGE_SIZE)
        .lean();
      if (users.length === 0) break;
      lastId = users[users.length - 1]._id;
      usersChecked += users.length;

      const userIds = users.map((u) => u._id);
      const userById = new Map(users.map((u) => [u._id.toString(), u]));

      const [budgets, goals, overdrawnAccounts, recent] = await Promise.all([
        // Active budgets with their spend computed in the database: one
        // $lookup per budget over the (userId, type, date) index instead of
        // pulling every expense row into the function.
        Budget.aggregate<BudgetWithSpent>([
          {
            $match: {
              userId: { $in: userIds },
              startDate: { $lte: now },
              endDate: { $gte: now },
              allocated: { $gt: 0 },
            },
          },
          {
            $lookup: {
              from: Transaction.collection.name,
              let: {
                uid: "$userId",
                cat: "$category",
                start: "$startDate",
                end: "$endDate",
              },
              pipeline: [
                {
                  $match: {
                    $expr: {
                      $and: [
                        { $eq: ["$userId", "$$uid"] },
                        { $eq: ["$type", "expense"] },
                        { $eq: ["$category", "$$cat"] },
                        { $gte: ["$date", "$$start"] },
                        { $lte: ["$date", "$$end"] },
                      ],
                    },
                  },
                },
                { $group: { _id: null, total: { $sum: "$amount" } } },
              ],
              as: "spentAgg",
            },
          },
          {
            $project: {
              userId: 1,
              name: 1,
              category: 1,
              allocated: 1,
              spent: {
                $ifNull: [{ $arrayElemAt: ["$spentAgg.total", 0] }, 0],
              },
            },
          },
        ]),
        Goal.find(
          {
            userId: { $in: userIds },
            isCompleted: false,
            deadline: { $lte: sevenDaysFromNow, $gte: now },
          },
          { userId: 1, accountId: 1, name: 1, target: 1, deadline: 1 },
        ).lean(),
        Account.find(
          {
            userId: { $in: userIds },
            balance: { $lt: 0 },
            isSystem: { $ne: true },
            isDeleted: { $ne: true },
          },
          { userId: 1, name: 1, balance: 1 },
        ).lean(),
        // Everything these users were already alerted about in the dedupe
        // window, in one query (replaces one findOne per candidate alert).
        Notification.find(
          {
            userId: { $in: userIds },
            type: { $in: ["budget", "goal", "system"] },
            createdAt: { $gte: dedupeSince },
          },
          { userId: 1, type: 1, title: 1 },
        ).lean(),
      ]);

      const alreadySent = new Set(
        recent.map((n) => `${n.userId.toString()}|${n.type}|${n.title}`),
      );

      // Goal progress = linked account balance; batch-load those accounts.
      const goalAccountIds = goals
        .map((g) => g.accountId)
        .filter((id): id is ObjectId => Boolean(id));
      const goalAccounts = goalAccountIds.length
        ? await Account.find({ _id: { $in: goalAccountIds } }, { balance: 1 }).lean()
        : [];
      const balanceByAccount = new Map(
        goalAccounts.map((a) => [String(a._id), a.balance || 0]),
      );

      const pending: PendingNotification[] = [];
      const queue = (n: PendingNotification) => {
        const key = `${n.userId}|${n.type}|${n.title}`;
        if (alreadySent.has(key)) return;
        alreadySent.add(key); // also dedupes within this run
        pending.push(n);
      };

      // ── 1. Budget Alerts ──
      for (const budget of budgets) {
        const userId = budget.userId.toString();
        const u = userById.get(userId);
        const fmt = moneyFormatter(u?.currency, u?.locale);
        const pct = Math.round((budget.spent / budget.allocated) * 100);
        const spent = fmt.format(budget.spent);
        const allocated = fmt.format(budget.allocated);
        const data = { budgetId: budget._id.toString() };

        if (pct >= 100) {
          queue({
            userId,
            type: "budget",
            title: `Budget Exceeded: ${budget.name}`,
            message: `You've spent ${spent} of ${allocated} (${pct}%) on ${budget.category}`,
            data,
          });
        } else if (pct >= 80) {
          queue({
            userId,
            type: "budget",
            title: `Budget Warning: ${budget.name}`,
            message: `You've used ${pct}% of your ${budget.category} budget (${spent} / ${allocated})`,
            data,
          });
        }
      }

      // ── 2. Goal Deadline Approaching ──
      for (const goal of goals) {
        const userId = goal.userId.toString();
        const u = userById.get(userId);
        const fmt = moneyFormatter(u?.currency, u?.locale);
        const saved = balanceByAccount.get(String(goal.accountId)) ?? 0;
        const remaining = goal.target - saved;
        const daysLeft = Math.ceil(
          ((goal.deadline as Date).getTime() - now.getTime()) /
            (1000 * 60 * 60 * 24),
        );
        const days = `${daysLeft} day${daysLeft !== 1 ? "s" : ""} left`;

        queue({
          userId,
          type: "goal",
          title: `Goal Deadline: ${goal.name}`,
          message:
            remaining > 0
              ? `${days} — ${fmt.format(remaining)} to go`
              : `${days} — you've reached your target!`,
          data: { goalId: String(goal._id) },
        });
      }

      // ── 3. Overdrawn Accounts ──
      for (const account of overdrawnAccounts) {
        const userId = account.userId.toString();
        const u = userById.get(userId);
        const fmt = moneyFormatter(u?.currency, u?.locale);
        queue({
          userId,
          type: "system",
          title: `Low Balance: ${account.name}`,
          message: `Your ${account.name} account is overdrawn (${fmt.format(account.balance)})`,
          data: { accountId: String(account._id) },
        });
      }

      await runWithConcurrency(pending, CREATE_CONCURRENCY, async (n) => {
        // Users were pre-filtered on User.notifications, so skip the
        // per-notification lookup. createNotification never throws.
        const created = await createNotification({ ...n, pushEnabled: true });
        if (created) totalNotifications++;
      });

      if (users.length < USER_PAGE_SIZE) break;
    }

    return Response.json({
      message: `Cron completed. ${totalNotifications} notification(s) created.`,
      type: "success",
      success: true,
      data: { totalNotifications, usersChecked },
    });
  } catch (error) {
    console.error("Cron /api/cron/notifications error:", error);
    return Response.json(
      { message: "Cron job failed", type: "error", success: false },
      { status: 500 },
    );
  }
}
