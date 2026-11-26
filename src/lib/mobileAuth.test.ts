import { describe, it, expect, beforeAll, afterEach } from "vitest";
import {
  signMobileJwt,
  verifyMobileJwt,
  signMobileState,
  verifyMobileState,
  isAllowedReturnUrl,
  isValidCodeChallenge,
  isValidCodeVerifier,
  pkceChallengeFor,
} from "./mobileAuth";
import { verifyMobileAccessTokenEdge } from "./mobileJwtEdge";

// The mobile bearer JWT is the entire auth boundary for the React Native app,
// so signature/expiry/secret/purpose binding must hold. The base secret is
// read lazily, so setting it before the first sign/verify is enough.
const SECRET = "test-secret-please-do-not-use-in-prod-000000";
const USER = "64b7f0c2a1b2c3d4e5f60718"; // valid ObjectId shape
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

beforeAll(() => {
  process.env.NEXTAUTH_SECRET = SECRET;
  delete process.env.MOBILE_JWT_SECRET;
});

afterEach(() => {
  process.env.NEXTAUTH_SECRET = SECRET;
  delete process.env.MOBILE_JWT_SECRET;
});

// Re-encode a token's payload segment with a tampered field but keep the
// original signature — the classic "edit the claims" forgery attempt.
function tamperPayload(token: string, mutate: (p: Record<string, unknown>) => void) {
  const [h, b, s] = token.split(".");
  const json = JSON.parse(Buffer.from(b, "base64url").toString("utf-8"));
  mutate(json);
  return `${h}.${Buffer.from(JSON.stringify(json)).toString("base64url")}.${s}`;
}

const access = () => signMobileJwt({ sub: USER, email: "a@b.com", sid: "sess_1" });

describe("mobile JWT sign/verify", () => {
  it("round-trips a valid token with its session id", () => {
    const payload = verifyMobileJwt(access());
    expect(payload?.sub).toBe(USER);
    expect(payload?.email).toBe("a@b.com");
    expect(payload?.sid).toBe("sess_1");
    expect(payload?.typ).toBe("access");
    expect(payload?.exp).toBeGreaterThan(payload!.iat);
  });

  it("rejects a token with a tampered signature", () => {
    const [h, b] = access().split(".");
    expect(verifyMobileJwt(`${h}.${b}.deadbeef`)).toBeNull();
  });

  it("rejects a token whose claims were edited without re-signing", () => {
    const forged = tamperPayload(access(), (p) => {
      p.sub = "64b7f0c2a1b2c3d4e5f60799";
    });
    expect(verifyMobileJwt(forged)).toBeNull();
  });

  it("rejects a malformed token", () => {
    expect(verifyMobileJwt("not-a-jwt")).toBeNull();
    expect(verifyMobileJwt("only.two")).toBeNull();
  });

  it("rejects a token signed under a different secret", () => {
    const token = access();
    process.env.NEXTAUTH_SECRET = "a-completely-different-secret-11111111111111";
    expect(verifyMobileJwt(token)).toBeNull();
  });

  it("prefers MOBILE_JWT_SECRET so mobile tokens rotate independently", () => {
    const token = access();
    process.env.MOBILE_JWT_SECRET = "dedicated-mobile-secret-2222222222222222222";
    expect(verifyMobileJwt(token)).toBeNull();
    expect(verifyMobileJwt(access())).not.toBeNull();
  });

  it("rejects an already-expired token", () => {
    const expired = tamperPayload(access(), (p) => {
      p.exp = Math.floor(Date.now() / 1000) - 10;
    });
    expect(verifyMobileJwt(expired)).toBeNull();
  });

  it("never accepts an OAuth state token as an access token (purpose binding)", () => {
    const state = signMobileState({ returnTo: "moneynest://auth", codeChallenge: CHALLENGE });
    expect(verifyMobileJwt(state)).toBeNull();
  });
});

describe("proxy (Web Crypto) verifier agrees with the Node signer", () => {
  it("accepts a token minted by signMobileJwt", async () => {
    expect(await verifyMobileAccessTokenEdge(access())).toBe(USER);
  });

  it("rejects forged, expired, wrong-purpose and wrong-secret tokens", async () => {
    const token = access();
    const [h, b] = token.split(".");
    expect(await verifyMobileAccessTokenEdge(`${h}.${b}.AAAA`)).toBeNull();
    expect(
      await verifyMobileAccessTokenEdge(
        tamperPayload(token, (p) => {
          p.exp = 1;
        }),
      ),
    ).toBeNull();
    const state = signMobileState({ returnTo: "moneynest://auth", codeChallenge: CHALLENGE });
    expect(await verifyMobileAccessTokenEdge(state)).toBeNull();
    process.env.NEXTAUTH_SECRET = "a-completely-different-secret-11111111111111";
    expect(await verifyMobileAccessTokenEdge(token)).toBeNull();
  });
});

describe("OAuth return-url allowlist", () => {
  it.each([
    "moneynest://auth",
    "exp://127.0.0.1:19000/--/auth",
    "exp://192.168.1.20:8081/--/auth",
    "exp+money-nest://auth",
  ])("allows the app sign-in link %s (dev)", (url) => {
    expect(isAllowedReturnUrl(url)).toBe(true);
  });

  it.each([
    "https://evil.com",
    "http://phish.example",
    "javascript:alert(1)",
    "//evil.com",
    "moneynestX://not-us",
    // Prefix matches used to pass — and the bounce page embedded them.
    "moneynest://auth</script><script>alert(1)</script>",
    "moneynest://x",
    "moneynest://auth?n=1",
    "moneynest://auth#frag",
    'moneynest://auth"onload="x',
    // Loose dev-host checks used to pass these.
    "exp://10.evil.com:8081/--/auth",
    "exp://127.0.0.1@evil.com/--/auth",
    "exp://192.168.1.20:8081/--/other",
  ])("rejects %s", (url) => {
    expect(isAllowedReturnUrl(url)).toBe(false);
  });

  it("accepts only the production app link when NODE_ENV=production", () => {
    const prev = process.env.NODE_ENV;
    (process.env as Record<string, string>).NODE_ENV = "production";
    try {
      expect(isAllowedReturnUrl("moneynest://auth")).toBe(true);
      expect(isAllowedReturnUrl("exp+money-nest://auth")).toBe(false);
      expect(isAllowedReturnUrl("exp://127.0.0.1:19000/--/auth")).toBe(false);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prev;
    }
  });
});

describe("PKCE", () => {
  it("computes the S256 challenge as base64url(sha256(verifier))", async () => {
    const verifier = "a".repeat(43);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    expect(pkceChallengeFor(verifier)).toBe(Buffer.from(digest).toString("base64url"));
    expect(isValidCodeChallenge(pkceChallengeFor(verifier))).toBe(true);
  });

  it("validates verifier and challenge shapes", () => {
    expect(isValidCodeVerifier("a".repeat(42))).toBe(false);
    expect(isValidCodeVerifier("a".repeat(43))).toBe(true);
    expect(isValidCodeVerifier("a".repeat(129))).toBe(false);
    expect(isValidCodeVerifier("a".repeat(42) + "/")).toBe(false);
    expect(isValidCodeChallenge(CHALLENGE)).toBe(true);
    expect(isValidCodeChallenge(CHALLENGE + "=")).toBe(false);
    expect(isValidCodeChallenge("short")).toBe(false);
  });
});

describe("mobile OAuth state token", () => {
  it("round-trips returnTo and the PKCE challenge", () => {
    const token = signMobileState({ returnTo: "moneynest://auth", codeChallenge: CHALLENGE });
    const payload = verifyMobileState(token);
    expect(payload?.returnTo).toBe("moneynest://auth");
    expect(payload?.codeChallenge).toBe(CHALLENGE);
  });

  it("rejects a state token whose returnTo was swapped to a foreign URL", () => {
    const token = signMobileState({ returnTo: "moneynest://auth", codeChallenge: CHALLENGE });
    const forged = tamperPayload(token, (p) => {
      p.returnTo = "https://evil.com";
    });
    expect(verifyMobileState(forged)).toBeNull();
  });

  it("never accepts an access token as a state token", () => {
    expect(verifyMobileState(access())).toBeNull();
  });
});
