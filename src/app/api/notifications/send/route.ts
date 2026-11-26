// app/api/notifications/send/route.ts
//
// POST → send a (test) web push notification to the current user's own
// subscribed browsers. Body validated by `sendBodySchema`; `url` must be a
// same-origin path because the service worker opens it on click.
import { connectToDatabase } from "@/lib/mongodb";
import PushSubscription from "@/models/PushSubscription";
import webpush from "web-push";
import { getUserId } from "@/lib/mobileAuth";
import {
  isAllowedPushEndpoint,
  readJson,
  sendBodySchema,
  validationError,
} from "../schemas";

const PUSH_TIMEOUT_MS = 5000;

// Lazy VAPID init — ensures env vars are loaded. Returns false (instead of
// throwing a message that would be echoed to the client) when unconfigured.
function initVapid(): boolean {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT || "mailto:admin@moneynest.app";

  if (!publicKey || !privateKey) return false;

  webpush.setVapidDetails(subject, publicKey, privateKey);
  return true;
}

// POST: Send push notification to current user
export async function POST(req: Request) {
  try {
    const userId = await getUserId(req);
    if (!userId) {
      return Response.json(
        { message: "Unauthorized", type: "error", success: false },
        { status: 401 },
      );
    }

    const parsed = sendBodySchema.safeParse(await readJson(req));
    if (!parsed.success) return validationError(parsed.error);
    const { title, body, url } = parsed.data;

    if (!initVapid()) {
      console.error(
        "POST /api/notifications/send: VAPID keys not configured (NEXT_PUBLIC_VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY)",
      );
      return Response.json(
        {
          message: "Push notifications are not configured on the server",
          type: "error",
          success: false,
        },
        { status: 503 },
      );
    }

    await connectToDatabase();

    // Find all subscriptions for this user
    const subscriptions = await PushSubscription.find({ userId }).lean();

    if (subscriptions.length === 0) {
      return Response.json(
        {
          message: "No push subscriptions found. Enable notifications first.",
          type: "warning",
          success: false,
        },
        { status: 404 },
      );
    }

    const payload = JSON.stringify({
      title,
      body,
      icon: "/web-app-manifest-192x192.png",
      badge: "/web-app-manifest-192x192.png",
      url: url || "/dashboard",
    });

    // Send to all user's subscriptions
    const results = await Promise.allSettled(
      subscriptions.map(async (sub) => {
        // Legacy rows predating endpoint validation: drop, never send.
        if (!isAllowedPushEndpoint(sub.endpoint)) {
          await PushSubscription.deleteOne({ _id: sub._id });
          throw new Error("Removed subscription with unsupported endpoint");
        }
        try {
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: {
                p256dh: sub.keys.p256dh,
                auth: sub.keys.auth,
              },
            },
            payload,
            { timeout: PUSH_TIMEOUT_MS },
          );
        } catch (error: unknown) {
          // Remove invalid/expired subscriptions
          if (
            error instanceof webpush.WebPushError &&
            (error.statusCode === 410 || error.statusCode === 404)
          ) {
            await PushSubscription.deleteOne({ _id: sub._id });
          }
          throw error;
        }
      }),
    );

    const sent = results.filter((r) => r.status === "fulfilled").length;
    const failed = results.length - sent;

    // Log failures for debugging — status codes only. Endpoints are
    // capability URLs and must not end up in log drains.
    results.forEach((r, i) => {
      if (r.status === "rejected") {
        const reason = r.reason;
        const detail =
          reason instanceof webpush.WebPushError
            ? `HTTP ${reason.statusCode}`
            : reason instanceof Error
              ? reason.name
              : "unknown";
        console.error(`Push to sub[${i}] failed: ${detail}`);
      }
    });

    return Response.json({
      message: `Notification sent to ${sent} device(s)${failed > 0 ? `, ${failed} failed` : ""}`,
      type: sent > 0 ? "success" : "error",
      success: sent > 0,
      data: { sent, failed },
    });
  } catch (error) {
    console.error("POST /api/notifications/send error:", error);
    return Response.json(
      {
        message: "Failed to send notification",
        type: "error",
        success: false,
      },
      { status: 500 },
    );
  }
}
