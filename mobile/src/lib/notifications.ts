// lib/notifications.ts — Push & local notifications.
//
// Four concerns live here so they stay coordinated:
//
//   1. A Zustand store of per-user preferences (push / email / budget /
//      invest), keyed by user._id and persisted in AsyncStorage — same
//      shape as security.ts so the layout's hydration loop is symmetric.
//
//   2. The OS permission + Expo push token flow, wrapped behind a single
//      `setPushNotif(true)` call so the Settings toggle can stay dumb.
//
//   3. Server push registration (`syncServerPush`): once we have permission
//      + a token, POST it with the user's prefs to
//      /api/notifications/mobile-token so the backend can send budget /
//      investment pushes. Re-POSTed whenever a pref changes; DELETEd when
//      push is turned off and on logout.
//
//   4. A local-notification fallback (`notifyBudgetCrossed`) for an expense
//      that pushes a tracked budget over 80% / 100%. Only used while server
//      push is NOT active for this user (Expo Go, no FCM credentials, a
//      registration failure) — otherwise the server sends the same alert and
//      the user would get it twice.
//
// ── Expo Go workaround ───────────────────────────────────────────────
// SDK 53+ removed remote-push support from Expo Go, and even *importing*
// expo-notifications now crashes the dev bridge because the package
// eagerly registers a push-token listener at module load (the
// DevicePushTokenAutoRegistration.fx side-effect file throws).
//
// So we don't static-import expo-notifications at all. Instead we
// `require()` it lazily inside `getNotifications()`, and that function
// short-circuits to `null` whenever the app is running in Expo Go.
//
// Net effect:
//   • Expo Go: store works, Settings UI works, prefs persist. Toggling
//     "Push notifications" surfaces a friendly "use a dev build" alert.
//     No real banners fire.
//   • Dev build / TestFlight / Play Store build: full functionality —
//     OS permission prompt, Expo push token, server registration,
//     foreground handler, tap routing.

import { Platform } from "react-native";
import * as Device from "expo-device";
import Constants from "expo-constants";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useCurrency } from "@/lib/currency";

const KEY_PREFIX = "@money-nest/notif";
const k = (suffix: string, uid: string) => `${KEY_PREFIX}/${suffix}:${uid}`;

const PUSH_API_TIMEOUT_MS = 10_000;

const persist = async (key: string, val: string) => {
  try {
    await AsyncStorage.setItem(key, val);
  } catch {
    // Sandboxed storage failure is non-fatal; in-memory state still
    // reflects the user's choice for this session.
  }
};

// ── Lazy expo-notifications loader ──────────────────────────────────

// Both checks because `appOwnership` is the legacy API (still set on
// Android SDK 55) and `executionEnvironment === "storeClient"` is the
// modern equivalent. Belt + braces — one of them will catch Expo Go on
// any platform/SDK combo we'll plausibly ship against.
const isExpoGo =
  Constants.appOwnership === "expo" ||
  Constants.executionEnvironment === "storeClient";

type NotificationsModule = typeof import("expo-notifications");
// `undefined` = not yet attempted; `null` = attempted and unavailable.
// This three-state lets us cache both the success and failure paths
// without retrying require() on every call.
let _Notifications: NotificationsModule | null | undefined;

function getNotifications(): NotificationsModule | null {
  if (isExpoGo || Platform.OS === "web") return null;
  if (_Notifications !== undefined) return _Notifications;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    _Notifications = require("expo-notifications") as NotificationsModule;
    return _Notifications;
  } catch {
    _Notifications = null;
    return null;
  }
}

// Mirrors `Notifications.PermissionStatus`. Inlined so callers outside
// this module don't need to depend on expo-notifications' type surface.
type PermissionStatus = "granted" | "denied" | "undetermined";

// Android channel id. The backend sends Expo pushes with this channelId —
// keep it stable.
export const ANDROID_CHANNEL_ID = "default";

// ── Boot-time handler config ────────────────────────────────────────

let __handlerConfigured = false;
export function configureNotificationHandler() {
  if (__handlerConfigured) return;
  __handlerConfigured = true;
  const N = getNotifications();
  if (!N) return;

  N.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: true,
    }),
  });

  // Android channel: without an explicit HIGH-importance channel,
  // notifications appear silently under "Misc" and many users never
  // see them. Done here (not lazily) so the very first notif routes
  // correctly even before the user opens Settings.
  //
  // PRIVATE lockscreen visibility: alerts carry amounts ("₹4,200 left of
  // your Food budget"), so on a secure lock screen Android shows only
  // "Money Nest — Contents hidden". NOTE: Android freezes channel settings
  // at first creation, so installs that already created "default" keep
  // their old visibility until the app is reinstalled / data cleared.
  if (Platform.OS === "android") {
    N.setNotificationChannelAsync(ANDROID_CHANNEL_ID, {
      name: "General alerts",
      importance: N.AndroidImportance.HIGH,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: "#2563eb",
      lockscreenVisibility: N.AndroidNotificationVisibility.PRIVATE,
    }).catch(() => {
      // OS may reject channel creation on very early boot; safe to ignore.
    });
  }
}

// ── Tap routing ─────────────────────────────────────────────────────

/** `data` payload carried by our pushes / local notifications. Keys are
 *  part of the server contract (budget → `{ type: "budget", budgetId }`). */
export interface NotificationData {
  type?: string;
  budgetId?: string;
  goalId?: string;
  holdingId?: string;
  transactionId?: string;
}

/**
 * Calls `onTap(data)` when the user taps a notification — both while the app
 * is running and for the tap that cold-started it. Returns an unsubscribe.
 */
export function subscribeToNotificationTaps(
  onTap: (data: NotificationData) => void,
): () => void {
  const N = getNotifications();
  if (!N) return () => {};
  const seen = new Set<string>();
  const handle = (resp: { notification: { request: { identifier: string; content: { data?: unknown } } } } | null) => {
    if (!resp) return;
    const id = resp.notification.request.identifier;
    if (seen.has(id)) return;
    seen.add(id);
    const data = resp.notification.request.content.data;
    onTap(data && typeof data === "object" ? (data as NotificationData) : {});
  };
  const sub = N.addNotificationResponseReceivedListener(handle);
  N.getLastNotificationResponseAsync()
    .then((resp) => {
      handle(resp);
      // Don't replay the same cold-start tap after a sign-out/sign-in.
      return N.clearLastNotificationResponseAsync();
    })
    .catch(() => {});
  return () => sub.remove();
}

// ── Permission + token ──────────────────────────────────────────────

async function fetchExpoPushToken(N: NotificationsModule): Promise<string | null> {
  if (!Device.isDevice) return null; // simulators can't receive remote push
  const projectId = Constants.expoConfig?.extra?.eas?.projectId as
    | string
    | undefined;
  if (!projectId) return null;
  try {
    const t = await N.getExpoPushTokenAsync({ projectId });
    return t.data;
  } catch {
    // Typically: no FCM credentials configured for this Android build.
    return null;
  }
}

async function requestAndRegister(): Promise<{
  ok: boolean;
  status: PermissionStatus;
  token: string | null;
  reason?: string;
}> {
  const N = getNotifications();
  if (!N) {
    return {
      ok: false,
      status: "undetermined",
      token: null,
      reason:
        "Expo Go doesn't support notifications. Switch to a development build to enable them.",
    };
  }
  const cur = await N.getPermissionsAsync();
  let status = cur.status as PermissionStatus;
  if (status !== "granted") {
    const res = await N.requestPermissionsAsync();
    status = res.status as PermissionStatus;
  }
  if (status !== "granted") {
    return { ok: false, status, token: null, reason: "OS permission denied" };
  }
  const token = await fetchExpoPushToken(N);
  return {
    ok: true,
    status,
    token,
    reason: token ? undefined : "Push token unavailable: local alerts only",
  };
}

// ── Persisted preferences store ─────────────────────────────────────

interface NotifPrefsState {
  currentUserId: string | null;
  hydrated: boolean;

  pushNotif: boolean;
  emailDigests: boolean;
  budgetAlerts: boolean;
  investUpdates: boolean;

  expoPushToken: string | null;
  permissionStatus: PermissionStatus;
  /** True once the backend has accepted this device's push token — the
   *  server is then the source of budget alerts and local ones are muted. */
  serverPushActive: boolean;

  hydrateFor: (userId: string | null) => Promise<void>;
  setPushNotif: (next: boolean) => Promise<{ ok: boolean; reason?: string }>;
  setEmailDigests: (next: boolean) => Promise<void>;
  setBudgetAlerts: (next: boolean) => Promise<void>;
  setInvestUpdates: (next: boolean) => Promise<void>;
}

// Defaults: everything important on, investment chatter off — opts a
// first-time user into the alerts that actually save them money without
// us prompting OS permission until they explicitly tap the switch.
const DEFAULTS = {
  pushNotif: true,
  emailDigests: true,
  budgetAlerts: true,
  investUpdates: false,
};

export const useNotifPrefs = create<NotifPrefsState>((set, get) => ({
  currentUserId: null,
  hydrated: false,
  ...DEFAULTS,
  expoPushToken: null,
  permissionStatus: "undetermined",
  serverPushActive: false,

  hydrateFor: async (uid) => {
    if (get().currentUserId === uid && get().hydrated) return;
    if (!uid) {
      set({
        currentUserId: null,
        hydrated: true,
        ...DEFAULTS,
        expoPushToken: null,
        permissionStatus: "undetermined",
        serverPushActive: false,
      });
      return;
    }
    try {
      const [push, mail, budget, invest, token, serverPush] = await Promise.all([
        AsyncStorage.getItem(k("push", uid)),
        AsyncStorage.getItem(k("mail", uid)),
        AsyncStorage.getItem(k("budget", uid)),
        AsyncStorage.getItem(k("invest", uid)),
        AsyncStorage.getItem(k("token", uid)),
        AsyncStorage.getItem(k("serverPush", uid)),
      ]);
      // Probe the OS permission status only if the module is actually
      // loadable — in Expo Go we leave it as `undetermined` so the
      // gating logic in notifyBudgetCrossed never tries to fire.
      let permissionStatus: PermissionStatus = "undetermined";
      const N = getNotifications();
      if (N) {
        try {
          const p = await N.getPermissionsAsync();
          permissionStatus = p.status as PermissionStatus;
        } catch {
          // Probe failure non-fatal — we'll re-check next time the
          // toggle is flipped.
        }
      }
      set({
        currentUserId: uid,
        hydrated: true,
        pushNotif: push === null ? DEFAULTS.pushNotif : push === "1",
        emailDigests: mail === null ? DEFAULTS.emailDigests : mail === "1",
        budgetAlerts: budget === null ? DEFAULTS.budgetAlerts : budget === "1",
        investUpdates:
          invest === null ? DEFAULTS.investUpdates : invest === "1",
        expoPushToken: token,
        permissionStatus,
        serverPushActive: serverPush === "1",
      });
    } catch {
      set({ currentUserId: uid, hydrated: true, serverPushActive: false });
    }
  },

  setPushNotif: async (next) => {
    const uid = get().currentUserId;
    if (next) {
      // Turning ON: route through the OS permission + token flow.
      // If the OS says no, we leave the toggle off so the UI doesn't
      // lie to the user about being subscribed.
      const result = await requestAndRegister();
      if (!result.ok) {
        set({ pushNotif: false, permissionStatus: result.status });
        if (uid) await persist(k("push", uid), "0");
        return { ok: false, reason: result.reason };
      }
      set({
        pushNotif: true,
        permissionStatus: result.status,
        expoPushToken: result.token ?? get().expoPushToken,
      });
      if (uid) {
        await persist(k("push", uid), "1");
        if (result.token) await persist(k("token", uid), result.token);
      }
      void syncServerPush();
      return { ok: true, reason: result.reason };
    }
    // Turning OFF: stop firing notifications and drop the server
    // registration. We deliberately don't revoke OS permission — that's
    // the user's job in system Settings.
    set({ pushNotif: false });
    if (uid) await persist(k("push", uid), "0");
    unregisterRequested = true;
    void syncServerPush();
    return { ok: true };
  },

  setEmailDigests: async (next) => {
    const uid = get().currentUserId;
    set({ emailDigests: next });
    if (uid) await persist(k("mail", uid), next ? "1" : "0");
  },
  setBudgetAlerts: async (next) => {
    const uid = get().currentUserId;
    set({ budgetAlerts: next });
    if (uid) await persist(k("budget", uid), next ? "1" : "0");
    void syncServerPush();
  },
  setInvestUpdates: async (next) => {
    const uid = get().currentUserId;
    set({ investUpdates: next });
    if (uid) await persist(k("invest", uid), next ? "1" : "0");
    void syncServerPush();
  },
}));

// ── Server push registration ────────────────────────────────────────

async function markServerPush(uid: string, active: boolean) {
  if (useNotifPrefs.getState().currentUserId !== uid) return;
  useNotifPrefs.setState({ serverPushActive: active });
  await persist(k("serverPush", uid), active ? "1" : "0");
}

async function deleteServerToken(authToken: string, pushToken: string) {
  await api("/api/notifications/mobile-token", {
    method: "DELETE",
    body: { token: pushToken },
    token: authToken,
    timeoutMs: PUSH_API_TIMEOUT_MS,
    signOutOn401: false,
  });
}

async function doSyncServerPush(): Promise<void> {
  const authToken = useAuth.getState().token;
  const authUid = useAuth.getState().user?._id;
  const prefs = useNotifPrefs.getState();
  const uid = prefs.currentUserId;
  // Only act once the prefs store is loaded for the signed-in user.
  if (!authToken || !uid || uid !== authUid) return;

  const N = getNotifications();
  if (!N) {
    await markServerPush(uid, false);
    return;
  }

  if (!prefs.pushNotif) {
    // DELETE when the user just switched push off, or when an earlier
    // DELETE didn't get through (serverPushActive still set). It's
    // idempotent server-side.
    const wantsDelete = unregisterRequested || prefs.serverPushActive;
    unregisterRequested = false;
    if (wantsDelete && prefs.expoPushToken) {
      try {
        await deleteServerToken(authToken, prefs.expoPushToken);
      } catch {
        // Offline etc.: keep serverPushActive so the next sync retries.
        return;
      }
    }
    await markServerPush(uid, false);
    return;
  }

  let status = prefs.permissionStatus;
  try {
    status = (await N.getPermissionsAsync()).status as PermissionStatus;
  } catch {
    // keep the cached status
  }
  if (status !== prefs.permissionStatus) useNotifPrefs.setState({ permissionStatus: status });
  if (status !== "granted") {
    await markServerPush(uid, false);
    return;
  }

  // Re-fetch every sync: Expo push tokens can rotate (reinstall, FCM
  // token refresh), and the server should always hold the current one.
  const pushToken = (await fetchExpoPushToken(N)) ?? prefs.expoPushToken;
  if (!pushToken) {
    await markServerPush(uid, false);
    return;
  }
  if (pushToken !== prefs.expoPushToken) {
    useNotifPrefs.setState({ expoPushToken: pushToken });
    await persist(k("token", uid), pushToken);
  }

  // Re-read: prefs may have changed while we awaited the OS.
  const latest = useNotifPrefs.getState();
  if (latest.currentUserId !== uid) return;
  try {
    await api("/api/notifications/mobile-token", {
      method: "POST",
      body: {
        token: pushToken,
        platform: Platform.OS === "ios" ? "ios" : "android",
        prefs: {
          budgetAlerts: latest.budgetAlerts,
          investUpdates: latest.investUpdates,
        },
      },
      token: authToken,
      timeoutMs: PUSH_API_TIMEOUT_MS,
    });
    await markServerPush(uid, true);
  } catch (e) {
    // An HTTP rejection means the server won't push to us → local alerts
    // take over. A network failure/timeout (status 0 or a fetch TypeError)
    // says nothing new, so keep the last known state.
    if (e instanceof ApiError && e.status > 0) await markServerPush(uid, false);
  }
}

// Serialise syncs: toggles can fire several in quick succession and the
// last POST must carry the latest prefs.
let syncChain: Promise<void> = Promise.resolve();
let unregisterRequested = false;

/** Register / refresh / drop this device's push token on the backend to
 *  match the current prefs. Safe to call any time; never throws. */
export function syncServerPush(): Promise<void> {
  syncChain = syncChain.then(doSyncServerPush).catch(() => {});
  return syncChain;
}

/** Logout helper: remove this device's token from the backend. */
export async function unregisterServerPush(authToken: string): Promise<void> {
  const { expoPushToken, currentUserId } = useNotifPrefs.getState();
  try {
    if (expoPushToken) await deleteServerToken(authToken, expoPushToken);
  } finally {
    if (currentUserId) await markServerPush(currentUserId, false);
  }
}

// ── Local notification: budget threshold crossed ────────────────────
//
// Cooldown lives in module scope so a flurry of expense entries doesn't
// fire the same alert ten times. Resets on app restart — fine, because
// the threshold-crossing detection is already idempotent for the same
// budget in the same period (we only fire when the *previous* spend
// was below the band).

const COOLDOWN_MS = 30 * 60 * 1000;
const lastFired = new Map<string, number>();

export interface BudgetCrossedArgs {
  budgetId: string;
  budgetName: string;
  category: string;
  spent: number;
  allocated: number;
  /** Which band the new spend crossed — 80% warning or 100% blown. */
  threshold: 80 | 100;
}

export async function notifyBudgetCrossed(args: BudgetCrossedArgs) {
  const { pushNotif, budgetAlerts, permissionStatus, serverPushActive } =
    useNotifPrefs.getState();
  if (!pushNotif || !budgetAlerts) return;
  if (permissionStatus !== "granted") return;
  // The backend sends this alert as a push while our token is registered.
  if (serverPushActive) return;

  const N = getNotifications();
  if (!N) return;

  const cooldownKey = `${args.budgetId}@${args.threshold}`;
  const last = lastFired.get(cooldownKey) ?? 0;
  if (Date.now() - last < COOLDOWN_MS) return;
  lastFired.set(cooldownKey, Date.now());

  const pct = Math.round((args.spent / args.allocated) * 100);
  const remaining = Math.max(0, args.allocated - args.spent);
  const sym = useCurrency.getState().info().symbol;
  const title =
    args.threshold === 100
      ? `Budget reached — ${args.budgetName}`
      : `Budget at ${pct}% — ${args.budgetName}`;
  const body =
    args.threshold === 100
      ? `You've spent ${sym}${fmt(args.spent)} of your ${sym}${fmt(args.allocated)} ${args.category} budget.`
      : `${sym}${fmt(remaining)} left of your ${sym}${fmt(args.allocated)} ${args.category} budget.`;

  try {
    await N.scheduleNotificationAsync({
      content: {
        title,
        body,
        sound: "default",
        // Read by the tap router in _layout (subscribeToNotificationTaps).
        // Same keys the server uses — keep stable.
        data: { type: "budget", budgetId: args.budgetId },
      },
      // Fire immediately. On Android route through our channel so the
      // PRIVATE lock-screen visibility applies to local alerts too.
      trigger:
        Platform.OS === "android" ? { channelId: ANDROID_CHANNEL_ID } : null,
    });
  } catch {
    // Scheduling can fail if the OS revoked permission mid-session.
  }
}

function fmt(n: number): string {
  return n.toLocaleString("en-IN", { maximumFractionDigits: 0 });
}
