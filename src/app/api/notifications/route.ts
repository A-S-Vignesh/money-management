// app/api/notifications/route.ts
//
// GET → paginated notifications for the current user + unread count.
// Query: ?page=1&limit=10&type=all|budget|goal|transaction|system&read=true|false
import { z } from "zod";
import { connectToDatabase } from "@/lib/mongodb";
import Notification from "@/models/Notification";
import { getUserId } from "@/lib/mobileAuth";

// Unknown/garbage params fall back to defaults instead of reaching Mongo
// (e.g. `?type[$ne]=x` can't become an operator: we only read strings, and
// `type` must be one of the known values).
const querySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).catch(1),
  limit: z.coerce.number().int().min(1).max(50).catch(10),
  type: z
    .enum(["all", "budget", "goal", "transaction", "system"])
    .catch("all"),
  read: z.enum(["true", "false"]).optional().catch(undefined),
});

// GET: Fetch notifications with pagination + unread count
export async function GET(req: Request) {
  try {
    const userId = await getUserId(req);
    if (!userId) {
      return Response.json(
        { message: "Unauthorized", type: "error", success: false },
        { status: 401 },
      );
    }

    const { searchParams } = new URL(req.url);
    const { page, limit, type, read } = querySchema.parse({
      page: searchParams.get("page") ?? undefined,
      limit: searchParams.get("limit") ?? undefined,
      type: searchParams.get("type") ?? undefined,
      read: searchParams.get("read") ?? undefined,
    });
    const skip = (page - 1) * limit;

    // Build filter
    const query: Record<string, unknown> = { userId };
    if (type !== "all") query.type = type;
    if (read === "true") query.isRead = true;
    else if (read === "false") query.isRead = false;

    await connectToDatabase();

    // Run queries in parallel
    const [notifications, total, unreadCount] = await Promise.all([
      Notification.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Notification.countDocuments(query),
      Notification.countDocuments({ userId, isRead: false }),
    ]);

    return Response.json({
      message: "Notifications fetched successfully",
      type: "success",
      success: true,
      data: notifications,
      unreadCount,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error("GET /api/notifications error:", error);
    return Response.json(
      {
        message: "Failed to fetch notifications",
        type: "error",
        success: false,
      },
      { status: 500 },
    );
  }
}
