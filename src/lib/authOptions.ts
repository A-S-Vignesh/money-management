// lib/authOptions.ts
import GoogleProvider, { type GoogleProfile } from "next-auth/providers/google";
import { connectToDatabase } from "@/lib/mongodb";
import User from "@/models/User";
import { findOrCreateGoogleUser } from "@/lib/provisionUser";
import { NextAuthOptions } from "next-auth";

export const authOptions: NextAuthOptions = {
  providers: [
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID as string,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET as string,
    }),
  ],
  session: {
    strategy: "jwt", // ✅ use JWT sessions (better scaling)
  },
  secret: process.env.NEXTAUTH_SECRET,
  callbacks: {
    // --- SIGN IN ---
    // Users are matched by email, so the email must be one Google has
    // verified — otherwise anyone who can put an unverified address on a
    // Google account could sign in as the real owner. Provisioning (user +
    // bootstrap accounts) is shared with the mobile sign-in paths.
    async signIn({ user, account, profile }) {
      if (account?.provider !== "google") return false;
      const google = profile as GoogleProfile | undefined;
      const email = google?.email ?? user.email;
      if (!email || google?.email_verified !== true) return false;

      const dbUser = await findOrCreateGoogleUser({
        sub: google.sub ?? account.providerAccountId,
        email,
        name: user.name,
        picture: user.image,
      });
      return !!dbUser;
    },

    // --- JWT CALLBACK ---
    async jwt({ token, user }) {
      if (user) {
        await connectToDatabase();
        const dbUser = await User.findOne({ email: user.email });
        if (dbUser) {
          token._id = dbUser._id.toString();
          token.role = dbUser.role;
          token.premium = dbUser.premium;
        }
      }
      return token;
    },

    // --- SESSION CALLBACK ---
    async session({ session, token }) {
      if (session.user) {
        session.user._id = token._id;
        session.user.role = token.role;
        session.user.premium = token.premium;
      }
      return session;
    },
  },
};
