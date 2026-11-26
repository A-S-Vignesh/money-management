// lib/auth.ts
// Auth store: JWT token + user, persisted in expo-secure-store (encrypted on
// device, iOS items pinned to WHEN_UNLOCKED_THIS_DEVICE_ONLY — see
// secureStorage.ts). Web's NextAuth flow is unchanged; mobile uses Bearer
// tokens obtained through the PKCE code exchange in lib/oauth.ts.
//
// signOut() here is the LOCAL half of logging out (memory, caches, disk).
// User-initiated logout goes through lib/session.ts, which first revokes the
// server session + push token and then calls this.

import { AppState } from "react-native";
import { create } from "zustand";
import type { MobileAuthResponse } from "@/_shared";
import { queryClient } from "@/lib/queryClient";
import { clearPersistedQueryCache } from "@/lib/asyncStoragePersister";
import { clearExportFiles } from "@/lib/exportFiles";
import {
  migrateSecureItems,
  secureDelete,
  secureGet,
  secureSet,
} from "@/lib/secureStorage";

const TOKEN_KEY = "money_nest_jwt";
const USER_KEY = "money_nest_user";

export interface User {
  _id: string;
  email: string;
  name?: string;
  image?: string;
}

interface AuthState {
  token: string | null;
  user: User | null;
  hydrated: boolean;
  signIn: (payload: MobileAuthResponse) => Promise<void>;
  signOut: () => Promise<void>;
  hydrate: () => Promise<void>;
}

export const useAuth = create<AuthState>((set, get) => ({
  token: null,
  user: null,
  hydrated: false,

  // State updates land in memory FIRST (sync) so the auth gate sees the
  // new token immediately on the same render — otherwise the SecureStore
  // round-trip leaves a 100ms window where consumers still see `token=null`
  // and bounce back to login. If the writes fail, the user is still signed
  // in for the current session and we'll re-attempt on the next sign-in.
  signIn: async ({ token, user }) => {
    set({ token, user });
    try {
      await secureSet(TOKEN_KEY, token);
      await secureSet(USER_KEY, JSON.stringify(user));
    } catch {
      // Non-fatal; see above. Nothing logged — the error can echo the key.
    }
  },

  signOut: async () => {
    set({ token: null, user: null });
    // Drop the previous user's data from memory AND disk so a recycled or
    // shared device never surfaces it to the next session.
    queryClient.clear();
    await clearPersistedQueryCache();
    clearExportFiles();
    try {
      await Promise.all([secureDelete(TOKEN_KEY), secureDelete(USER_KEY)]);
    } catch {
      // Keychain unavailable (device locked) — the token is already gone
      // from memory and the server rejects revoked sessions anyway.
    }
  },

  hydrate: async () => {
    try {
      await migrateSecureItems([TOKEN_KEY, USER_KEY]);
      const [token, userRaw] = await Promise.all([
        secureGet(TOKEN_KEY),
        secureGet(USER_KEY),
      ]);
      const user = userRaw ? (JSON.parse(userRaw) as User) : null;
      set({ token: token && user ? token : null, user: token ? user : null, hydrated: true });
    } catch {
      // WHEN_UNLOCKED items can't be read while the device is locked (e.g.
      // the OS launched us in the background). Render signed-out for now and
      // retry once the user actually brings the app to the foreground,
      // instead of forcing a needless re-login.
      set({ hydrated: true });
      const sub = AppState.addEventListener("change", (next) => {
        if (next !== "active") return;
        sub.remove();
        if (!get().token) void get().hydrate();
      });
    }
  },
}));
