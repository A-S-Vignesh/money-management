import { connectToDatabase } from "@/lib/mongodb";
import Notification from "@/models/Notification";
import PushSubscription from "@/models/PushSubscription";
import MobilePushToken, { type MobilePushPrefs } from "@/models/MobilePushToken";
import User from "@/models/User";
import webpush from "web-push";
import { isAllowedPushEndpoint } from "@/app/api/notifications/schemas";

type NotificationType = "budget" | "goal" | "transaction" | "system";

interface CreateNotificationParams {
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  sendPush?: boolean;
  /**
   * Optional routing data for push taps, merged into the mobile push
   * `data` payload (e.g. `{ budgetId }` so the app can deep-link into that
   * budget). Values must be strings. Additive — existing callers can omit it.
   */
  data?: Record<string, string>;
  /**
   * The user's `User.notifications` flag when the caller already has it
   * (the cron batch-loads users). Omit to have it looked up.
   */
  pushEnabled?: boolean;
}

// Every push request (web-push or Expo) gets this budget. A slow push
// service must never hold a route handler — or the cron — hostage.
const PUSH_TIMEOUT_MS = 5000;

// Must match the Android channel the mobile app creates at boot
// (mobile/src/lib/notifications.ts → setNotificationChannelAsync("default")).
// Pushes to a channel that doesn't exist land silently under "Misc".
const EXPO_ANDROID_CHANNEL_ID = "default";
const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
const EXPO_BATCH_SIZE = 100; // Expo's documented per-request maximum

/**
 * Creates an in-app notification and optionally sends a push notification
 * (web push + Expo push to the mobile app).
 * Safe to call from any API route — never throws (logs errors instead), and
 * push delivery failures never fail the caller.
 */
export async function createNotification({
  userId,
  type,
  title,
  message,
  sendPush = true,
  data,
  pushEnabled,
}: CreateNotificationParams) {
  try {
    await connectToDatabase();

    // 1. Create in-app notification
    const notification = await Notification.create({
      userId,
      type,
      title,
      message,
    });

    // 2. Optionally send push notifications
    if (sendPush) {
      await sendPushToUser({
        userId,
        type,
        title,
        body: message,
        data: { ...data, notificationId: String(notification._id) },
        pushEnabled,
      });
    }

    return notification;
  } catch (error) {
    console.error("createNotification error:", error);
    return null;
  }
}

/**
 * Check if a similar notification was already sent in the last `hours` hours.
 * Used by the cron job to avoid duplicate alerts.
 */
export async function isDuplicateNotification(
  userId: string,
  type: NotificationType,
  title: string,
  hours: number = 24,
): Promise<boolean> {
  await connectToDatabase();
  const since = new Date(Date.now() - hours * 60 * 60 * 1000);
  const existing = await Notification.exists({
    userId,
    type,
    title,
    createdAt: { $gte: since },
  });
  return !!existing;
}

// Which mobile per-category toggle gates a notification type. Notification
// types without an entry (goal / transaction / system) are governed only by
// the master switches. There is no investment notification type in
// models/Notification.ts yet; the "invest"/"holding" mapping is in place so
// adding one automatically honours the app's "Investment updates" toggle.
export function mobilePrefFor(type: string): keyof MobilePushPrefs | null {
  if (type === "budget") return "budgetAlerts";
  if (type.startsWith("invest") || type.startsWith("holding")) return "investUpdates";
  return null;
}

interface PushParams {
  userId: string;
  type: string;
  title: string;
  body: string;
  data: Record<string, string>;
  pushEnabled?: boolean;
}

/**
 * Fan out to every channel the user has registered. Respects the account-
 * level `User.notifications` switch; each channel swallows its own errors.
 */
async function sendPushToUser(params: PushParams) {
  try {
    let enabled = params.pushEnabled;
    if (enabled === undefined) {
      const user = await User.findById(params.userId)
        .select("notifications")
        .lean();
      // Missing user (deleted mid-request) → nothing to deliver to.
      enabled = !!user && user.notifications !== false;
    }
    if (!enabled) return;

    await Promise.allSettled([sendWebPush(params), sendExpoPush(params)]);
  } catch (error) {
    console.error("sendPushToUser error:", error);
  }
}

/**
 * Send web push to all of a user's subscribed browsers.
 * Silently cleans up expired subscriptions.
 */
async function sendWebPush({ userId, title, body }: PushParams) {
  try {
    const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    const privateKey = process.env.VAPID_PRIVATE_KEY;
    const subject = process.env.VAPID_SUBJECT || "mailto:admin@moneynest.app";

    if (!publicKey || !privateKey) return;

    webpush.setVapidDetails(subject, publicKey, privateKey);

    const subscriptions = await PushSubscription.find({ userId }).lean();
    if (subscriptions.length === 0) return;

    const payload = JSON.stringify({
      title,
      body,
      icon: "/web-app-manifest-192x192.png",
      badge: "/web-app-manifest-192x192.png",
      url: "/dashboard/notifications",
    });

    await Promise.allSettled(
      subscriptions.map(async (sub) => {
        // Rows saved before the subscribe route validated endpoints could
        // point anywhere (SSRF). Never send to them; drop them instead.
        if (!isAllowedPushEndpoint(sub.endpoint)) {
          await PushSubscription.deleteOne({ _id: sub._id });
          return;
        }
        try {
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
            },
            payload,
            { timeout: PUSH_TIMEOUT_MS },
          );
          // Bump lastUsedAt so the TTL clock resets on this live device.
          // Fire-and-forget — a write failure here shouldn't mask success.
          PushSubscription.updateOne(
            { _id: sub._id },
            { $set: { lastUsedAt: new Date() } },
          ).catch(() => {});
        } catch (error: unknown) {
          if (
            error instanceof webpush.WebPushError &&
            (error.statusCode === 410 || error.statusCode === 404)
          ) {
            await PushSubscription.deleteOne({ _id: sub._id });
          }
        }
      }),
    );
  } catch (error) {
    console.error("sendWebPush error:", error);
  }
}

interface ExpoTicket {
  status: "ok" | "error";
  id?: string;
  message?: string;
  details?: { error?: string };
}

/**
 * Send to every Expo push token the user's devices registered, honouring
 * each device's per-category preferences. Tokens whose ticket comes back
 * `DeviceNotRegistered` (app uninstalled / token rotated) are deleted.
 */
async function sendExpoPush({ userId, type, title, body, data }: PushParams) {
  try {
    const tokens = await MobilePushToken.find({ userId })
      .select("token prefs")
      .lean();
    if (tokens.length === 0) return;

    const prefKey = mobilePrefFor(type);
    const targets = prefKey
      ? tokens.filter((t) => t.prefs?.[prefKey] !== false)
      : tokens;
    if (targets.length === 0) return;

    // Keys read by the app's notification tap handler — keep stable.
    // Budget alerts carry `budgetId` (passed by the caller via `data`).
    const payloadData = { ...data, type };

    const headers: Record<string, string> = {
      Accept: "application/json",
      "Accept-Encoding": "gzip, deflate",
      "Content-Type": "application/json",
    };
    // Only required when "Enhanced push security" is on for the Expo project.
    if (process.env.EXPO_ACCESS_TOKEN) {
      headers.Authorization = `Bearer ${process.env.EXPO_ACCESS_TOKEN}`;
    }

    const dead: string[] = [];
    const delivered: string[] = [];

    for (let i = 0; i < targets.length; i += EXPO_BATCH_SIZE) {
      const batch = targets.slice(i, i + EXPO_BATCH_SIZE);
      const messages = batch.map((t) => ({
        to: t.token,
        title,
        body,
        data: payloadData,
        sound: "default",
        priority: "high",
        channelId: EXPO_ANDROID_CHANNEL_ID,
      }));

      try {
        const res = await fetch(EXPO_PUSH_URL, {
          method: "POST",
          headers,
          body: JSON.stringify(messages),
          signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
        });
        if (!res.ok) {
          // Request-level rejection (auth, malformed batch). Log the status
          // only — the body can echo tokens back.
          console.error(`Expo push request failed with HTTP ${res.status}`);
          continue;
        }
        const json = (await res.json()) as { data?: ExpoTicket[] };
        const tickets = Array.isArray(json.data) ? json.data : [];
        // Tickets come back in the same order as the messages we sent.
        tickets.forEach((ticket, idx) => {
          const token = batch[idx]?.token;
          if (!token) return;
          if (ticket.status === "ok") delivered.push(token);
          else if (ticket.details?.error === "DeviceNotRegistered") dead.push(token);
        });
      } catch (error) {
        // Timeout / network error for this batch — move on to the next.
        console.error(
          "Expo push batch error:",
          error instanceof Error ? error.name : "unknown",
        );
      }
    }

    if (dead.length > 0) {
      await MobilePushToken.deleteMany({ token: { $in: dead } });
    }
    if (delivered.length > 0) {
      MobilePushToken.updateMany(
        { token: { $in: delivered } },
        { $set: { lastUsedAt: new Date() } },
      ).catch(() => {});
    }
  } catch (error) {
    console.error("sendExpoPush error:", error);
  }
}
