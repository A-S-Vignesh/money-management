// lib/security.ts
// Zustand store for app-level security preferences, scoped PER user:
//
//   - biometricEnabled    : whether to require Face ID / Touch ID / device
//                           passcode when resuming the app after the lock
//                           timeout has elapsed
//   - appLockTimeoutMs    : how long the app can be backgrounded before the
//                           next foreground transition requires re-auth
//   - hideBalanceOnOpen   : whether the dashboard's balance is rendered as
//                           dots until the user explicitly reveals it
//
// And the in-memory runtime flags that drive the lock overlay:
//
//   - locked              : true → render LockScreen on top of everything
//   - balanceHidden       : current visibility state of balance values;
//                           dashboard's eye-toggle flips this without
//                           changing the persisted preference
//
// Persistence keys are namespaced by Google `user._id` so different
// accounts on the same device have independent settings. Signing out
// reloads the store with the null-user defaults (all-off), and signing
// in as a different account loads that account's saved prefs (or
// defaults if it's their first time on this device).
//
// The biometric flag is the one that actually gates access, so it lives in
// SecureStore rather than plaintext AsyncStorage (where anything with file
// access — a backup tool, a rooted shell — could flip it to "0"). Values
// written by older builds are migrated on first read.

import { AppState } from "react-native";
import { create } from "zustand";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as LocalAuthentication from "expo-local-authentication";
import { secureGet, secureSet } from "@/lib/secureStorage";

const KEY_PREFIX = "@money-nest/sec";

function storageKey(suffix: "biometric" | "lockMs" | "hideBalance", userId: string) {
  return `${KEY_PREFIX}/${suffix}:${userId}`;
}
// SecureStore keys only allow [A-Za-z0-9._-].
function bioSecureKey(userId: string) {
  return `money_nest_bio_${userId.replace(/[^A-Za-z0-9._-]/g, "_")}`;
}

const DEFAULT_LOCK_MS = 60_000; // 1 minute — matches the Settings UI label

export const APP_LOCK_TIMEOUT_OPTIONS = [
  { ms: 0, label: "Immediately" },
  { ms: 15_000, label: "After 15 sec" },
  { ms: 30_000, label: "After 30 sec" },
  { ms: 60_000, label: "After 1 min" },
  { ms: 5 * 60_000, label: "After 5 min" },
  { ms: 15 * 60_000, label: "After 15 min" },
] as const;

export function lockTimeoutLabel(ms: number): string {
  const match = APP_LOCK_TIMEOUT_OPTIONS.find((o) => o.ms === ms);
  return match?.label ?? "After 1 min";
}

// ── Device authentication ────────────────────────────────────────────
//
// Every biometric / passcode prompt goes through authenticateDevice() so the
// lock gate can tell "the app left the foreground because the OS auth UI
// covered it" apart from a real backgrounding. Without this, the iOS Face ID
// sheet (→ "inactive") or Android's PIN-fallback activity (→ "background")
// stamps a backgrounded time, and with the "Immediately" timeout the app
// re-locks the instant the prompt succeeds — an endless unlock loop.
//
// Rules (applied in AppLockGate):
//   - "inactive" while a prompt is up (or just closed) is the OS sheet → ignored.
//   - "background" is still stamped (the user may really have left).
//   - "active" while a prompt is in flight isn't evaluated; the outcome
//     decides (settleAfterPrompt) — success is fresh proof of presence and
//     clears the stamp; failure/cancel applies the normal timeout check.

let promptsInFlight = 0;
let lastPromptEndedAt = 0;
// iOS can deliver the sheet's trailing "inactive" just after resolve.
const PROMPT_GRACE_MS = 1500;

export function isAuthPromptInFlight(): boolean {
  return promptsInFlight > 0;
}

export function isWithinAuthPromptGrace(): boolean {
  return promptsInFlight > 0 || Date.now() - lastPromptEndedAt < PROMPT_GRACE_MS;
}

export async function authenticateDevice(
  promptMessage: string,
): Promise<LocalAuthentication.LocalAuthenticationResult> {
  promptsInFlight++;
  let success = false;
  try {
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage,
      cancelLabel: "Cancel",
      // Falls back to device passcode/PIN when biometrics are unavailable,
      // not enrolled, or repeatedly fail — matches banking apps.
      disableDeviceFallback: false,
      // Android: only Class 3 biometrics (fingerprint / 3D face). Camera-based
      // Class 2 face unlock can be fooled by a photo; the PIN fallback above
      // still covers devices that only have weak biometrics.
      biometricsSecurityLevel: "strong",
    });
    success = result.success;
    return result;
  } finally {
    promptsInFlight--;
    lastPromptEndedAt = Date.now();
    if (promptsInFlight === 0) settleAfterPrompt(success);
  }
}

// AppLockGate skipped the "active" that ended the prompt; resolve it here.
function settleAfterPrompt(success: boolean) {
  const s = useSecurity.getState();
  if (success) {
    // The owner just authenticated: a background stamp taken while the OS
    // auth UI covered the app must not lock on return.
    s.noteBackgroundedAt(null);
    return;
  }
  // Still away (system-cancelled because the user left)? The next "active"
  // event will judge the stamp normally.
  if (AppState.currentState !== "active" || s.backgroundedAt == null) return;
  if (
    s.currentUserId &&
    s.biometricEnabled &&
    shouldLockOnResume(s.backgroundedAt, s.appLockTimeoutMs)
  ) {
    s.lock();
  }
  s.noteBackgroundedAt(null);
}

/** True when the device has some way (biometric or passcode) to satisfy a
 *  prompt. Used to decide whether failing closed would brick the app. */
export async function canAuthenticateDevice(): Promise<boolean> {
  try {
    const level = await LocalAuthentication.getEnrolledLevelAsync();
    return level !== LocalAuthentication.SecurityLevel.NONE;
  } catch {
    return false;
  }
}

/**
 * Decide whether a resume after backgrounding must lock. Uses BOTH clocks:
 * wall-clock elapsed (survives the device sleeping) and a monotonic clock
 * (immune to the user winding the system clock back). A negative wall-clock
 * gap means the clock was turned back — treat that as suspicious and lock.
 */
export function shouldLockOnResume(
  since: { wall: number; mono: number } | null,
  timeoutMs: number,
): boolean {
  if (!since) return false;
  const wallElapsed = Date.now() - since.wall;
  if (wallElapsed < 0) return true;
  const monoElapsed = monotonicNow() - since.mono;
  return Math.max(wallElapsed, monoElapsed) >= timeoutMs;
}

export function monotonicNow(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

// ── Store ────────────────────────────────────────────────────────────

interface SecurityState {
  // Identity this store is currently configured for. Null when signed-out.
  currentUserId: string | null;

  // Persisted-per-account preferences
  biometricEnabled: boolean;
  appLockTimeoutMs: number;
  hideBalanceOnOpen: boolean;

  // In-memory runtime state
  locked: boolean;
  balanceHidden: boolean;
  /** When the app last left the foreground (wall + monotonic), or null. */
  backgroundedAt: { wall: number; mono: number } | null;
  hydrated: boolean;

  // Persisted-preference setters (no-ops when signed-out / currentUserId is null)
  setBiometricEnabled: (next: boolean) => Promise<void>;
  setAppLockTimeoutMs: (next: number) => Promise<void>;
  setHideBalanceOnOpen: (next: boolean) => Promise<void>;
  cycleAppLockTimeout: () => Promise<void>;

  // Runtime helpers
  lock: () => void;
  unlock: () => void;
  setBalanceHidden: (next: boolean) => void;
  noteBackgroundedAt: (at: { wall: number; mono: number } | null) => void;

  /**
   * Load (or reload) preferences for the given user. Pass `null` when
   * signed-out to drop everything back to the safe defaults. Idempotent
   * for the same userId — safe to call from a useEffect that depends on
   * `user?._id`.
   */
  hydrateFor: (userId: string | null) => Promise<void>;
}

async function persist(key: string, value: string) {
  try {
    await AsyncStorage.setItem(key, value);
  } catch {
    // Storage may be unavailable in sandboxed contexts — non-fatal.
  }
}

async function readBiometricFlag(userId: string): Promise<boolean> {
  const secure = await secureGet(bioSecureKey(userId));
  if (secure !== null) return secure === "1";
  // One-time migration from the plaintext AsyncStorage key.
  const legacyKey = storageKey("biometric", userId);
  const legacy = await AsyncStorage.getItem(legacyKey);
  if (legacy !== null) {
    await secureSet(bioSecureKey(userId), legacy === "1" ? "1" : "0");
    await AsyncStorage.removeItem(legacyKey).catch(() => {});
  }
  return legacy === "1";
}

export const useSecurity = create<SecurityState>((set, get) => ({
  currentUserId: null,

  biometricEnabled: false,
  appLockTimeoutMs: DEFAULT_LOCK_MS,
  hideBalanceOnOpen: false,

  locked: false,
  balanceHidden: false,
  backgroundedAt: null,
  hydrated: false,

  setBiometricEnabled: async (next) => {
    const uid = get().currentUserId;
    if (uid) {
      // Persist first: if the keychain write fails we must not show the
      // lock as on (it would silently be off after the next launch).
      await secureSet(bioSecureKey(uid), next ? "1" : "0");
    }
    set({ biometricEnabled: next });
  },

  setAppLockTimeoutMs: async (next) => {
    const uid = get().currentUserId;
    set({ appLockTimeoutMs: next });
    if (uid) await persist(storageKey("lockMs", uid), String(next));
  },

  setHideBalanceOnOpen: async (next) => {
    // Apply to the current session immediately so the user sees the effect
    // without re-launching: flipping ON re-hides; flipping OFF reveals.
    const uid = get().currentUserId;
    set({ hideBalanceOnOpen: next, balanceHidden: next });
    if (uid) await persist(storageKey("hideBalance", uid), next ? "1" : "0");
  },

  cycleAppLockTimeout: async () => {
    const uid = get().currentUserId;
    const cur = get().appLockTimeoutMs;
    const idx = APP_LOCK_TIMEOUT_OPTIONS.findIndex((o) => o.ms === cur);
    const next =
      APP_LOCK_TIMEOUT_OPTIONS[(idx + 1) % APP_LOCK_TIMEOUT_OPTIONS.length].ms;
    set({ appLockTimeoutMs: next });
    if (uid) await persist(storageKey("lockMs", uid), String(next));
  },

  lock: () => set({ locked: true }),
  unlock: () => set({ locked: false, backgroundedAt: null }),
  setBalanceHidden: (next) => set({ balanceHidden: next }),
  noteBackgroundedAt: (at) => set({ backgroundedAt: at }),

  hydrateFor: async (userId) => {
    // Skip redundant reloads (e.g. an effect re-runs but the user didn't
    // actually change). Still flip `hydrated` to true so consumers know
    // the initial load has completed.
    if (get().currentUserId === userId && get().hydrated) return;

    if (!userId) {
      // Signed-out: reset to defaults, clear runtime flags.
      set({
        currentUserId: null,
        biometricEnabled: false,
        appLockTimeoutMs: DEFAULT_LOCK_MS,
        hideBalanceOnOpen: false,
        locked: false,
        balanceHidden: false,
        backgroundedAt: null,
        hydrated: true,
      });
      return;
    }

    try {
      const [biometricEnabled, lockMs, hide] = await Promise.all([
        readBiometricFlag(userId),
        AsyncStorage.getItem(storageKey("lockMs", userId)),
        AsyncStorage.getItem(storageKey("hideBalance", userId)),
      ]);
      const parsedLockMs = lockMs ? Number(lockMs) : DEFAULT_LOCK_MS;
      const appLockTimeoutMs =
        Number.isFinite(parsedLockMs) && parsedLockMs >= 0
          ? parsedLockMs
          : DEFAULT_LOCK_MS;
      const hideBalanceOnOpen = hide === "1";
      set({
        currentUserId: userId,
        biometricEnabled,
        appLockTimeoutMs,
        hideBalanceOnOpen,
        balanceHidden: hideBalanceOnOpen,
        // Lock whenever we hydrate prefs for a user that has biometric
        // unlock enabled. This fires on cold start AND on every fresh
        // sign-in — so signing out and back in does NOT bypass the
        // biometric requirement (closes the "logout to skip lock" hole).
        // Google sign-in alone isn't sufficient: if a stolen device
        // still has the Google account session live, the lock screen
        // is the second factor.
        locked: biometricEnabled,
        hydrated: true,
      });
    } catch {
      // Fail CLOSED: if we can't read whether the lock is on (keychain or
      // storage error), assume it is and hide balances. The only exception
      // is a device with no biometric/passcode at all — a lock nobody can
      // satisfy would just brick the app, so there we fall back to open.
      const enforceable = await canAuthenticateDevice();
      set({
        currentUserId: userId,
        biometricEnabled: enforceable,
        appLockTimeoutMs: DEFAULT_LOCK_MS,
        hideBalanceOnOpen: true,
        balanceHidden: true,
        locked: enforceable,
        hydrated: true,
      });
    }
  },
}));
