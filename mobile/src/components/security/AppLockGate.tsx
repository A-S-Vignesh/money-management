// components/security/AppLockGate.tsx
// Foreground-resume security gate. Tracks the AppState lifecycle and
// flips `useSecurity.locked` to true when:
//
//   1. The user is signed in (lock makes no sense pre-auth)
//   2. Biometric unlock is enabled in Settings
//   3. The app was backgrounded for ≥ appLockTimeoutMs (or the clock was
//      wound back — see shouldLockOnResume)
//
// Also re-hides the dashboard balance on every foreground transition if
// `hideBalanceOnOpen` is set, so the value never lingers visible after a
// brief switch to another app.
//
// When `locked` is true, this component overlays <LockScreen /> on top
// of `children` so the rest of the navigator stays mounted underneath
// (avoids re-fetching data after every unlock).
//
// Layering caveat: BottomSheet and Drawer render RN <Modal>s, which are
// separate native windows ABOVE this root view — an overlay here can't cover
// them. So those components hide their Modal while `locked` (their form
// state lives in the parent, so a half-filled sheet comes back intact after
// unlock). A top-most <Modal> for the lock itself was rejected: iOS can't
// present a second sibling modal while one is already up.
//
// While signed in, screenshots / screen recording are blocked and the OS
// app-switcher thumbnail is blanked (FLAG_SECURE on Android, a native blur
// overlay on iOS).

import { useEffect, useState } from "react";
import { AppState, type AppStateStatus, Platform, View } from "react-native";
import * as ScreenCapture from "expo-screen-capture";

import { useAuth } from "@/lib/auth";
import {
  isAuthPromptInFlight,
  isWithinAuthPromptGrace,
  monotonicNow,
  shouldLockOnResume,
  useSecurity,
} from "@/lib/security";
import { LockScreen } from "./LockScreen";

interface Props {
  children: React.ReactNode;
}

const SCREEN_CAPTURE_KEY = "money-nest-session";

export function AppLockGate({ children }: Props) {
  const token = useAuth((s) => s.token);
  const authReady = useAuth((s) => s.hydrated);

  const hydrated = useSecurity((s) => s.hydrated);
  const locked = useSecurity((s) => s.locked);
  const biometricEnabled = useSecurity((s) => s.biometricEnabled);
  const unlock = useSecurity((s) => s.unlock);

  // App-switcher / multitasking privacy cover. Raised whenever the app leaves
  // the foreground so a shoulder-surfer during the switch never sees
  // financial data — independent of the biometric-lock setting. (The OS
  // snapshot itself is covered natively, see the screen-capture effect.)
  const [obscured, setObscured] = useState(false);

  // If the user signs out, drop the lock so the next sign-in lands on
  // the dashboard directly — no leftover lock overlay over the auth flow.
  useEffect(() => {
    if (authReady && !token && locked) unlock();
  }, [token, authReady, locked, unlock]);

  // If biometric was just disabled while the screen is locked, drop the
  // lock — there's no auth method left to satisfy it.
  useEffect(() => {
    if (locked && !biometricEnabled) unlock();
  }, [biometricEnabled, locked, unlock]);

  // Screenshot / recording / app-switcher protection while signed in.
  useEffect(() => {
    if (!authReady || Platform.OS === "web") return;
    if (token) {
      ScreenCapture.preventScreenCaptureAsync(SCREEN_CAPTURE_KEY).catch(() => {});
      if (Platform.OS === "ios") {
        ScreenCapture.enableAppSwitcherProtectionAsync(1).catch(() => {});
      }
    } else {
      ScreenCapture.allowScreenCaptureAsync(SCREEN_CAPTURE_KEY).catch(() => {});
      if (Platform.OS === "ios") {
        ScreenCapture.disableAppSwitcherProtectionAsync().catch(() => {});
      }
    }
  }, [token, authReady]);

  // Read live store state inside the listener (getState) rather than a
  // render-time ref: "inactive" → "background" can fire back-to-back before
  // React re-renders, and a stale ref re-stamped the time, shortening the
  // measured gap.
  useEffect(() => {
    if (!hydrated) return;
    const onChange = (next: AppStateStatus) => {
      const signedIn = !!useAuth.getState().token;
      const sec = useSecurity.getState();

      // The OS biometric sheet pushes the app to "inactive" (iOS) — that's
      // not the user leaving; ignore it, or "Immediately" re-locks right
      // after unlock. (See authenticateDevice for the full rules.)
      if (next === "inactive" && isWithinAuthPromptGrace()) return;

      if (next === "background" || next === "inactive") {
        // No cover over the OS auth UI (Android's PIN screen backgrounds
        // us); FLAG_SECURE still blanks the app-switcher thumbnail.
        if (signedIn && !isAuthPromptInFlight()) setObscured(true);
        // Stamp the moment we left the foreground so the next resume can
        // measure the gap. "inactive" fires on iOS during multitasking
        // peek / Control Center; we treat it the same as background to
        // be safe.
        if (sec.backgroundedAt == null) {
          sec.noteBackgroundedAt({ wall: Date.now(), mono: monotonicNow() });
        }
        return;
      }
      if (next === "active") {
        setObscured(false);
        // Returning from the OS auth UI: its outcome decides — see
        // settleAfterPrompt in lib/security.ts.
        if (isAuthPromptInFlight()) return;
        const since = sec.backgroundedAt;
        sec.noteBackgroundedAt(null);
        if (!signedIn) return; // signed-out → nothing to protect
        if (sec.hideBalanceOnOpen) sec.setBalanceHidden(true);
        if (!sec.biometricEnabled) return;
        if (shouldLockOnResume(since, sec.appLockTimeoutMs)) sec.lock();
      }
    };
    const sub = AppState.addEventListener("change", onChange);
    return () => sub.remove();
  }, [hydrated]);

  // Don't render the lock until auth + security stores are both hydrated,
  // otherwise we'd briefly show the lock screen over an empty app before
  // realising the user isn't signed in.
  const showLock = hydrated && authReady && !!token && locked;

  return (
    <View style={{ flex: 1 }} collapsable={false}>
      {/* Hidden from screen readers while locked, so VoiceOver/TalkBack
          can't read balances "through" the lock screen. */}
      <View
        style={{ flex: 1 }}
        collapsable={false}
        importantForAccessibility={showLock ? "no-hide-descendants" : "auto"}
        accessibilityElementsHidden={showLock}
      >
        {children}
      </View>
      {showLock ? <LockScreen /> : null}
      {obscured && !!token ? (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: "#4f46e5",
          }}
        />
      ) : null}
    </View>
  );
}
