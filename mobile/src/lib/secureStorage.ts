// lib/secureStorage.ts
// expo-secure-store wrappers that pin every secret to
// WHEN_UNLOCKED_THIS_DEVICE_ONLY on iOS: readable only while the device is
// unlocked, and excluded from iCloud/encrypted-backup restores onto another
// phone (the default, WHEN_UNLOCKED, migrates with backups). Android ignores
// the option — its Keystore-backed entries are device-bound already.
//
// Gotcha: SecureStore's iOS update path (SecItemUpdate) only replaces the
// value and keeps the item's original accessibility class, so we always
// delete before writing. That also transparently migrates values written by
// older builds the next time they're rewritten — see migrateSecureItems().

import * as SecureStore from "expo-secure-store";

export const SECURE_OPTS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export async function secureGet(key: string): Promise<string | null> {
  return SecureStore.getItemAsync(key, SECURE_OPTS);
}

export async function secureSet(key: string, value: string): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(key, SECURE_OPTS);
  } catch {
    // Nothing to delete — fine.
  }
  await SecureStore.setItemAsync(key, value, SECURE_OPTS);
}

export async function secureDelete(key: string): Promise<void> {
  await SecureStore.deleteItemAsync(key, SECURE_OPTS);
}

// One-time re-write of items stored by builds that used the default
// accessibility. Reads don't filter on accessibility, so the old value is
// still visible; re-setting it (delete + add) applies the new class.
const MIGRATION_MARKER = "money_nest_kc_v2";

export async function migrateSecureItems(keys: string[]): Promise<void> {
  try {
    if (await secureGet(MIGRATION_MARKER)) return;
    for (const key of keys) {
      const value = await secureGet(key);
      if (value !== null) await secureSet(key, value);
    }
    await secureSet(MIGRATION_MARKER, "1");
  } catch {
    // Device locked / keychain unavailable — retried on the next launch.
  }
}
