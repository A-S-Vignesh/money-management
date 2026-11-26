// app/api/profile/route.ts
//
// GET → the current user's profile (internal ids stripped).
// PUT → partial profile update, validated by updateProfileSchema.
import { connectToDatabase } from "@/lib/mongodb";
import User from "@/models/User";
import { updateProfileSchema } from "@/validations/profile";
import { getUserId } from "@/lib/mobileAuth";

const PROFILE_PROJECTION = "-password -googleId -__v";

const unauthorized = () =>
  Response.json(
    { message: "Unauthorized", type: "error", success: false },
    { status: 401 },
  );

const userNotFound = () =>
  Response.json(
    { message: "User not found", type: "error", success: false },
    { status: 404 },
  );

export async function GET(req: Request) {
  try {
    const userId = await getUserId(req);
    if (!userId) return unauthorized();

    await connectToDatabase();
    const user = await User.findById(userId).select(PROFILE_PROJECTION).lean();
    if (!user) return userNotFound();

    return Response.json({
      message: "Profile fetched successfully",
      type: "success",
      success: true,
      data: user,
    });
  } catch (err) {
    console.error("GET profile error:", err);
    return Response.json(
      { message: "Failed to fetch profile", type: "error", success: false },
      { status: 500 },
    );
  }
}

export async function PUT(req: Request) {
  try {
    const userId = await getUserId(req);
    if (!userId) return unauthorized();

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      body = undefined;
    }

    // Validate with Zod
    const result = updateProfileSchema.safeParse(body);
    if (!result.success) {
      return Response.json(
        {
          message: "Validation failed",
          type: "error",
          success: false,
          errors: result.error.flatten().fieldErrors,
        },
        { status: 400 },
      );
    }

    // Build update — only fields that are actually present. Cleared
    // optional fields are REMOVED ($unset), not set to null: phoneNo has a
    // sparse unique index, and a sparse index still indexes an explicit
    // null, so the second user to clear their phone used to hit E11000.
    const data = result.data;
    const $set: Record<string, unknown> = {};
    const $unset: Record<string, ""> = {};

    if (data.name !== undefined) $set.name = data.name;
    if (data.phoneNo !== undefined) {
      if (data.phoneNo) $set.phoneNo = data.phoneNo;
      else $unset.phoneNo = "";
    }
    if (data.dob !== undefined) {
      const dob = data.dob ? new Date(data.dob) : null;
      if (dob && !Number.isNaN(dob.getTime())) $set.dob = dob;
      else if (!data.dob) $unset.dob = "";
      else {
        return Response.json(
          {
            message: "Validation failed",
            type: "error",
            success: false,
            errors: { dob: ["Enter a valid date"] },
          },
          { status: 400 },
        );
      }
    }
    if (data.currency !== undefined) $set.currency = data.currency;
    if (data.lang !== undefined) $set.lang = data.lang;
    if (data.notifications !== undefined) $set.notifications = data.notifications;
    if (data.twoFactorAuth !== undefined) $set.twoFactorAuth = data.twoFactorAuth;
    if (data.onboardingDismissed !== undefined)
      $set.onboardingDismissed = data.onboardingDismissed;

    const update: Record<string, unknown> = {};
    if (Object.keys($set).length) update.$set = $set;
    if (Object.keys($unset).length) update.$unset = $unset;

    await connectToDatabase();

    const updatedUser = await User.findByIdAndUpdate(userId, update, {
      new: true,
      runValidators: true,
    })
      .select(PROFILE_PROJECTION)
      .lean();

    if (!updatedUser) return userNotFound();

    return Response.json({
      message: "Profile updated successfully",
      type: "success",
      success: true,
      data: updatedUser,
    });
  } catch (err) {
    // Unique-index collision (phone number already on another account).
    // Deliberately generic: naming the field would confirm that a given
    // phone number is registered to someone.
    if ((err as { code?: number })?.code === 11000) {
      return Response.json(
        {
          message: "These details can't be saved. Please check and try again.",
          type: "error",
          success: false,
        },
        { status: 409 },
      );
    }
    console.error("PUT profile error:", err);
    return Response.json(
      { message: "Failed to update profile", type: "error", success: false },
      { status: 500 },
    );
  }
}
