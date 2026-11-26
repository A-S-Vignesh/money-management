// lib/asyncStoragePersister.ts
// Persist the React Query cache to AsyncStorage so the app can show
// cached data when offline. Throttled to 1 write/sec to avoid
// hammering AsyncStorage on rapid-fire invalidations.
//
// SECURITY: AsyncStorage is UNENCRYPTED on-device storage. This app's queries
// are almost entirely financial — balances, transactions, holdings, budgets,
// goals, profile — so nothing is written to disk unless its root key is on
// the explicit ALLOW-list below. (The previous deny-list failed open: any new
// query key silently landed in plaintext until someone remembered to list
// it.) Mutations are never persisted either (see `shouldDehydrateMutation`
// in _layout.tsx) — a paused offline "add transaction" would otherwise sit on
// disk with its full payload. The auth JWT lives in expo-secure-store, see
// lib/auth.ts. If offline caching of financial data is wanted later, swap
// this for an encrypted persister rather than widening the allow-list.

import AsyncStorage from "@react-native-async-storage/async-storage";
import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";

export const CACHE_KEY = "@money-nest/query-cache";

// Root query keys whose data is NOT sensitive and may be cached on disk
// (e.g. static reference data). Every current query carries user financial
// data, so this is intentionally empty. Add a key only after checking its
// response contains nothing user-specific.
const PERSISTABLE_QUERY_KEYS = new Set<string>([]);

export function shouldPersistQuery(query: { queryKey: readonly unknown[] }): boolean {
  const root = query.queryKey?.[0];
  return typeof root === "string" && PERSISTABLE_QUERY_KEYS.has(root);
}

// Drop the persisted cache from disk. Called on sign-out so a recycled or
// shared device never rehydrates the previous user's data.
export async function clearPersistedQueryCache(): Promise<void> {
  try {
    await AsyncStorage.removeItem(CACHE_KEY);
  } catch {
    /* best-effort */
  }
}

export const asyncStoragePersister = createAsyncStoragePersister({
  storage: AsyncStorage,
  key: CACHE_KEY,
  // Don't flush to disk on every single mutation — batch writes.
  throttleTime: 1000,
});
