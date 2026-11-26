// app/api/notifications/subscribe/route.ts
//
// POST   → register this browser's Web Push subscription for the user.
// DELETE → remove it.
//
// The subscription body is validated by `subscribeBodySchema`: the endpoint
// must be an https URL on a known push-service host and the keys must have
// the exact sizes RFC 8291 requires. Without that check, web-push would POST
// to any URL a user registered (SSRF into our own network).
import { connectToDatabase } from "@/lib/mongodb";
import PushSubscription from "@/models/PushSubscription";
import { getUserId } from "@/lib/mobileAuth";
import {
  readJson,
  subscribeBodySchema,
  unsubscribeBodySchema,
  validationError,
} from "../schemas";

const unauthorized = () =>
  Response.json(
    { message: "Unauthorized", type: "error", success: false },
    { status: 401 },
  );

// POST: Subscribe to push notifications
export async function POST(req: Request) {
  try {
    const userId = await getUserId(req);
    if (!userId) return unauthorized();

    const parsed = subscribeBodySchema.safeParse(await readJson(req));
    if (!parsed.success) return validationError(parsed.error);
    const { endpoint, keys } = parsed.data.subscription;

    await connectToDatabase();

    // Upsert keyed on the endpoint alone (it's unique). An endpoint is an
    // unguessable capability URL held by one browser profile, so whoever
    // presents it controls that browser: when a different user signs in on
    // the same browser and enables push, the row moves to them — otherwise
    // the previous user's financial alerts would keep landing there (and the
    // old (userId, endpoint)-scoped upsert hit E11000 → 500). Presenting
    // someone else's endpoint also requires replacing its keys, which makes
    // the original owner's device unable to decrypt — no data is exposed.
    await PushSubscription.findOneAndUpdate(
      { endpoint },
      {
        $set: {
          userId,
          endpoint,
          keys: { p256dh: keys.p256dh, auth: keys.auth },
          lastUsedAt: new Date(),
        },
      },
      { upsert: true, new: true, runValidators: true },
    );

    return Response.json({
      message: "Subscribed to push notifications",
      type: "success",
      success: true,
    });
  } catch (error) {
    console.error("POST /api/notifications/subscribe error:", error);
    return Response.json(
      { message: "Failed to subscribe", type: "error", success: false },
      { status: 500 },
    );
  }
}

// DELETE: Unsubscribe from push notifications
export async function DELETE(req: Request) {
  try {
    const userId = await getUserId(req);
    if (!userId) return unauthorized();

    const parsed = unsubscribeBodySchema.safeParse(await readJson(req));
    if (!parsed.success) return validationError(parsed.error);

    await connectToDatabase();
    // Scoped to the caller — you can only remove your own rows. Idempotent.
    await PushSubscription.deleteOne({
      userId,
      endpoint: parsed.data.endpoint,
    });

    return Response.json({
      message: "Unsubscribed from push notifications",
      type: "success",
      success: true,
    });
  } catch (error) {
    console.error("DELETE /api/notifications/subscribe error:", error);
    return Response.json(
      { message: "Failed to unsubscribe", type: "error", success: false },
      { status: 500 },
    );
  }
}
