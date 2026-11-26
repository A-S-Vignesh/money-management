// app/api/notifications/[id]/route.ts
//
// PATCH  → mark one notification as read.
// DELETE → delete one notification.
// Both scoped to the caller; a malformed id is a 404 (not a CastError 500).
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/mongodb";
import Notification from "@/models/Notification";
import { getUserId } from "@/lib/mobileAuth";

const unauthorized = () =>
  Response.json(
    { message: "Unauthorized", type: "error", success: false },
    { status: 401 },
  );

const notFound = () =>
  Response.json(
    { message: "Notification not found", type: "error", success: false },
    { status: 404 },
  );

// PATCH: Mark single notification as read
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const userId = await getUserId(req);
    if (!userId) return unauthorized();

    const { id } = await params;
    if (!mongoose.isValidObjectId(id)) return notFound();

    await connectToDatabase();
    const notification = await Notification.findOneAndUpdate(
      { _id: id, userId },
      { isRead: true },
      { new: true },
    ).lean();

    if (!notification) return notFound();

    return Response.json({
      message: "Notification marked as read",
      type: "success",
      success: true,
      data: notification,
    });
  } catch (error) {
    console.error("PATCH /api/notifications/[id] error:", error);
    return Response.json(
      {
        message: "Failed to update notification",
        type: "error",
        success: false,
      },
      { status: 500 },
    );
  }
}

// DELETE: Delete single notification
export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const userId = await getUserId(req);
    if (!userId) return unauthorized();

    const { id } = await params;
    if (!mongoose.isValidObjectId(id)) return notFound();

    await connectToDatabase();
    const notification = await Notification.findOneAndDelete({
      _id: id,
      userId,
    }).lean();

    if (!notification) return notFound();

    return Response.json({
      message: "Notification deleted",
      type: "success",
      success: true,
    });
  } catch (error) {
    console.error("DELETE /api/notifications/[id] error:", error);
    return Response.json(
      {
        message: "Failed to delete notification",
        type: "error",
        success: false,
      },
      { status: 500 },
    );
  }
}
