import { describe, expect, it } from "vitest";
import {
  PBKDF2_ITERATIONS,
  ZH_AUTH_ERROR_OVERRIDES,
  buildTrustedOrigins,
  errorResponse,
  extractBearerOrApiKey,
  extractParam,
  hasSessionCookie,
  hashApiKeyForLookup,
  hashPasswordPbkdf2,
  isLocalOrigin,
  jsonResponse,
  parseJsonObjectBody,
  resolveAuthSecret,
  resolveRequestOrigin,
  verifyPasswordPbkdf2,
} from "../src/pages-auth.js";

describe("wi-web-kit/pages-auth", () => {
  it("hashes and verifies passwords with Web Crypto PBKDF2-SHA256", async () => {
    const hash = await hashPasswordPbkdf2("s3cur3-passphrase!");
    expect(hash.startsWith(`pbkdf2_sha256:${PBKDF2_ITERATIONS}:`)).toBe(true);
    expect(await verifyPasswordPbkdf2({ hash, password: "s3cur3-passphrase!" })).toBe(true);
    expect(await verifyPasswordPbkdf2({ hash, password: "wrong-password" })).toBe(false);
    expect(await verifyPasswordPbkdf2({ hash: "bad:format", password: "x" })).toBe(false);
    expect(
      await verifyPasswordPbkdf2({
        hash: "pbkdf2_sha256:999:0011223344556677:00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
        password: "x",
      }),
    ).toBe(false);
  });

  it("detects Better Auth session cookies and extracts Bearer/API keys", async () => {
    const guestReq = new Request("https://app.example.com/api/bootstrap");
    expect(hasSessionCookie(guestReq)).toBe(false);
    expect(extractBearerOrApiKey(guestReq)).toBeNull();

    const cookieReq = new Request("https://app.example.com/api/bootstrap", {
      headers: { cookie: "theme=light; __Secure-better-auth.session_token=tok_abc.sig" },
    });
    expect(hasSessionCookie(cookieReq)).toBe(true);

    const customCookieReq = new Request("https://app.example.com/api/bootstrap", {
      headers: { cookie: "my-app.session_token=tok_123" },
    });
    expect(hasSessionCookie(customCookieReq, "my-app")).toBe(true);

    const bearerReq = new Request("https://app.example.com/api/items", {
      headers: { authorization: "Bearer fsk_live_test_token_123" },
    });
    expect(extractBearerOrApiKey(bearerReq)).toBe("fsk_live_test_token_123");

    const apiKeyReq = new Request("https://app.example.com/api/items", {
      headers: { "x-api-key": "fsk_alt_key" },
    });
    expect(extractBearerOrApiKey(apiKeyReq)).toBe("fsk_alt_key");

    const h1 = await hashApiKeyForLookup("fsk_live_test_token_123");
    const h2 = await hashApiKeyForLookup("fsk_live_test_token_123");
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("resolves secrets fail-closed on non-local origins and allows localhost fallback", () => {
    const devFallback = "local-dev-secret-at-least-32-chars-01";
    expect(isLocalOrigin("http://127.0.0.1:8788")).toBe(true);
    expect(isLocalOrigin("https://app.example.com")).toBe(false);

    expect(resolveAuthSecret({}, "https://app.example.com", devFallback)).toEqual({
      secret: null,
      source: null,
    });
    expect(resolveAuthSecret({}, "http://localhost:8788", devFallback)).toEqual({
      secret: devFallback,
      source: "dev_fallback",
    });
    expect(
      resolveAuthSecret(
        { BETTER_AUTH_SECRET: "prod-secret-value-over-16-chars" },
        "https://app.example.com",
        devFallback,
      ),
    ).toEqual({
      secret: "prod-secret-value-over-16-chars",
      source: "env",
    });
  });

  it("builds trusted origins including preview deployments and local dev", () => {
    const req = new Request("https://abc123.demo-app.pages.dev/api/auth/sign-in/email", {
      headers: { origin: "https://abc123.demo-app.pages.dev" },
    });
    expect(resolveRequestOrigin(req)).toBe("https://abc123.demo-app.pages.dev");

    const origins = buildTrustedOrigins({
      request: req,
      staticOrigins: ["https://demo.example.com"],
      envOrigins: ["https://demo.example.com/"],
      previewOriginPattern: /^https:\/\/[a-z0-9-]+\.demo-app\.pages\.dev$/i,
    });
    expect(origins).toContain("https://demo.example.com");
    expect(origins).toContain("https://abc123.demo-app.pages.dev");
  });

  it("builds no-store JSON/error responses and validates bounded JSON bodies", async () => {
    const okRes = jsonResponse({ ok: true });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("cache-control")).toBe("no-store");
    expect(okRes.headers.get("x-content-type-options")).toBe("nosniff");

    const errRes = errorResponse(403, "insufficient_scope", "Missing scope", {
      requiredScope: "items:write",
    });
    expect(errRes.status).toBe(403);
    expect(await errRes.json()).toEqual({
      ok: false,
      error: "insufficient_scope",
      message: "Missing scope",
      requiredScope: "items:write",
    });

    const parsedOk = await parseJsonObjectBody(
      new Request("https://app.example.com/api", {
        method: "POST",
        body: JSON.stringify({ name: "demo" }),
      }),
    );
    expect(parsedOk.ok).toBe(true);

    const parsedTooBig = await parseJsonObjectBody(
      new Request("https://app.example.com/api", {
        method: "POST",
        body: JSON.stringify({ pad: "x".repeat(500) }),
      }),
      64,
    );
    expect(parsedTooBig.ok).toBe(false);
    if (!parsedTooBig.ok) expect(parsedTooBig.response.status).toBe(413);

    const parsedArray = await parseJsonObjectBody(
      new Request("https://app.example.com/api", {
        method: "POST",
        body: "[]",
      }),
    );
    expect(parsedArray.ok).toBe(false);
    if (!parsedArray.ok) expect(parsedArray.response.status).toBe(400);

    expect(extractParam({ id: "abc" }, "id")).toBe("abc");
    expect(extractParam({ path: ["a", "b"] }, "path")).toBe("a/b");
  });

  it("ships unslop-clean Chinese auth error overrides free of honorifics", () => {
    const entries = Object.entries(ZH_AUTH_ERROR_OVERRIDES);
    expect(entries.length).toBeGreaterThanOrEqual(35);
    for (const [code, msg] of entries) {
      expect(msg.trim().length, code).toBeGreaterThan(0);
      expect(msg, `${code} must not contain honorific filler`).not.toMatch(
        /(?<!申|邀)请(?!求)|您|麻烦|感谢/,
      );
    }
  });
});
