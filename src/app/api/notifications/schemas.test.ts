import { describe, expect, it } from "vitest";
import {
  EXPO_PUSH_TOKEN_RE,
  isAllowedPushEndpoint,
  mobileTokenRegisterSchema,
  sendBodySchema,
  subscribeBodySchema,
} from "./schemas";

const b64url = (bytes: number[]) => Buffer.from(bytes).toString("base64url");
const P256DH = b64url([0x04, ...Array(64).fill(7)]); // 65 bytes, uncompressed point
const AUTH = b64url(Array(16).fill(9)); // 16 bytes

describe("isAllowedPushEndpoint", () => {
  it.each([
    "https://fcm.googleapis.com/fcm/send/abc:def",
    "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
    "https://web.push.apple.com/QGf8",
    "https://api.push.apple.com/3/device/x",
    "https://wns2-par02p.notify.windows.com/w/?token=BQYAAA",
  ])("accepts real push services: %s", (url) => {
    expect(isAllowedPushEndpoint(url)).toBe(true);
  });

  it.each([
    "https://10.0.0.5:8443/admin", // private IP
    "http://fcm.googleapis.com/fcm/send/x", // not https
    "https://fcm.googleapis.com:8443/fcm/send/x", // non-default port
    "https://user:pw@fcm.googleapis.com/fcm/send/x", // credentials
    "https://169.254.169.254/latest/meta-data", // cloud metadata
    "https://evilpush.apple.com/x", // suffix without label boundary
    "https://push.apple.com.evil.com/x", // allow-listed name as a prefix
    "https://fcm.googleapis.com.evil.com/x",
    "https://.notify.windows.com/x",
    "not a url",
  ])("rejects %s", (url) => {
    expect(isAllowedPushEndpoint(url)).toBe(false);
  });
});

describe("subscribeBodySchema", () => {
  const valid = {
    subscription: {
      endpoint: "https://fcm.googleapis.com/fcm/send/abc",
      expirationTime: null,
      keys: { p256dh: P256DH, auth: AUTH },
    },
  };

  it("accepts a well-formed browser subscription", () => {
    expect(subscribeBodySchema.safeParse(valid).success).toBe(true);
  });

  it("rejects keys with the wrong decoded size", () => {
    const bad = structuredClone(valid);
    bad.subscription.keys.auth = b64url(Array(15).fill(1));
    expect(subscribeBodySchema.safeParse(bad).success).toBe(false);

    const bad2 = structuredClone(valid);
    bad2.subscription.keys.p256dh = b64url([0x04, ...Array(63).fill(1)]);
    expect(subscribeBodySchema.safeParse(bad2).success).toBe(false);
  });

  it("rejects a p256dh that isn't an uncompressed point", () => {
    const bad = structuredClone(valid);
    bad.subscription.keys.p256dh = b64url([0x02, ...Array(64).fill(1)]);
    expect(subscribeBodySchema.safeParse(bad).success).toBe(false);
  });

  it("rejects an SSRF endpoint", () => {
    const bad = structuredClone(valid);
    bad.subscription.endpoint = "https://10.0.0.5:8443/";
    expect(subscribeBodySchema.safeParse(bad).success).toBe(false);
  });

  it("rejects oversized endpoints", () => {
    const bad = structuredClone(valid);
    bad.subscription.endpoint = `https://fcm.googleapis.com/${"a".repeat(2100)}`;
    expect(subscribeBodySchema.safeParse(bad).success).toBe(false);
  });
});

describe("sendBodySchema", () => {
  it("only allows same-origin click URLs", () => {
    const base = { title: "Hi", body: "There" };
    expect(sendBodySchema.safeParse({ ...base, url: "/dashboard/budgets" }).success).toBe(true);
    expect(sendBodySchema.safeParse({ ...base, url: "https://evil.com" }).success).toBe(false);
    expect(sendBodySchema.safeParse({ ...base, url: "//evil.com" }).success).toBe(false);
    expect(sendBodySchema.safeParse({ ...base, url: "/\\evil.com" }).success).toBe(false);
  });
});

describe("Expo push tokens", () => {
  it.each(["ExponentPushToken[AbCdEfGhIjKlMnOpQrStUv]", "ExpoPushToken[xyz-123_ABC]"])(
    "accepts %s",
    (t) => {
      expect(EXPO_PUSH_TOKEN_RE.test(t)).toBe(true);
    },
  );

  it.each(["ExponentPushToken[]", "ExponentPushToken[a b]", "FCMToken[abc]", "ExpoPushToken[a]]"])(
    "rejects %s",
    (t) => {
      expect(EXPO_PUSH_TOKEN_RE.test(t)).toBe(false);
    },
  );

  it("validates the registration body contract", () => {
    expect(
      mobileTokenRegisterSchema.safeParse({
        token: "ExponentPushToken[abc]",
        platform: "android",
        prefs: { budgetAlerts: true, investUpdates: false },
      }).success,
    ).toBe(true);
    expect(
      mobileTokenRegisterSchema.safeParse({
        token: "ExponentPushToken[abc]",
        platform: "web",
      }).success,
    ).toBe(false);
    expect(
      mobileTokenRegisterSchema.safeParse({
        token: `ExponentPushToken[${"a".repeat(200)}]`,
        platform: "ios",
      }).success,
    ).toBe(false);
  });
});
