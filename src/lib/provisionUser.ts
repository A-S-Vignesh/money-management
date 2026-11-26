// lib/provisionUser.ts
//
// Single find-or-create for Google sign-ins, shared by the web (NextAuth
// signIn callback) and both mobile entry points. Previously each path had
// its own copy that:
//   • created the user and its two bootstrap accounts as three separate
//     writes — a crash in between left a user with no wallet;
//   • raced on a concurrent first sign-in (web + phone at once) and threw a
//     duplicate-key 500;
//   • linked by email alone, so a different Google account presenting the
//     same email would be signed into the existing user.

import User, { IUser } from "@/models/User";
import Account from "@/models/Account";
import { connectToDatabase } from "@/lib/mongodb";
import { runInTransaction } from "@/lib/mongoTransaction";

export interface GoogleIdentity {
  sub: string; // Google's stable account id
  email: string; // must already be verified by the caller
  name?: string | null;
  picture?: string | null;
}

function isDuplicateKey(err: unknown): boolean {
  return (err as { code?: number })?.code === 11000;
}

// Google's `sub` is the stable identity; email is only the lookup key. If the
// stored googleId differs, a different Google account is claiming this
// email (e.g. a reassigned Workspace address) — refuse rather than merge.
function matchesIdentity(user: IUser, identity: GoogleIdentity): boolean {
  return !user.googleId || user.googleId === identity.sub;
}

/**
 * Returns the user for this verified Google identity, creating it (plus the
 * "Deleted Account" system account and "Main Wallet") atomically on first
 * sign-in. Returns null when the email belongs to a different Google account.
 */
export async function findOrCreateGoogleUser(
  identity: GoogleIdentity,
): Promise<IUser | null> {
  await connectToDatabase();

  const existing = await User.findOne({ email: identity.email });
  if (existing) {
    if (!matchesIdentity(existing, identity)) return null;
    if (!existing.googleId) {
      existing.googleId = identity.sub;
      await existing.save();
    }
    return existing;
  }

  try {
    return await runInTransaction(async (session) => {
      const [user] = await User.create(
        [
          {
            name: identity.name || identity.email.split("@")[0],
            email: identity.email,
            image: identity.picture ?? undefined,
            googleId: identity.sub,
            currency: "INR",
            lang: "en",
            notifications: true,
            twoFactorAuth: false,
          },
        ],
        { session },
      );
      await Account.create(
        [
          {
            userId: user._id,
            name: "Deleted Account",
            balance: 0,
            type: "system",
            isSystem: true,
          },
          {
            userId: user._id,
            name: "Main Wallet",
            balance: 0,
            type: "cash",
            isSystem: false,
          },
        ],
        { session, ordered: true },
      );
      return user;
    });
  } catch (err) {
    // A concurrent first sign-in won the race — use the user it created.
    if (!isDuplicateKey(err)) throw err;
    const winner = await User.findOne({ email: identity.email });
    if (!winner || !matchesIdentity(winner, identity)) return null;
    return winner;
  }
}
