import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginOption } from "vite";
import {
  createTelemetryClient,
  createTelemetryPolicy,
  parseSentryDsn,
  sanitizeTelemetryAttributes,
  wiSentryDsnGuard,
} from "../src/telemetry.js";

describe("wi-web-kit/telemetry", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("enforces privacy policy invariants and 400ms debounce floor", () => {
    const policy = createTelemetryPolicy("demo-app", 50);
    expect(policy.serviceName).toBe("demo-app");
    expect(policy.scopeName).toBe("demo-app.browser");
    expect(policy.consoleCapture).toBe(false);
    expect(policy.advancedNetworkCapture).toBe(false);
    expect(policy.forbidBinaryPayloads).toBe(true);
    expect(policy.sliderDebounceMs).toBe(400);
  });

  it("sanitizes binary payloads, data URLs, and sensitive keys", () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const clean = sanitizeTelemetryAttributes({
      view: "compare",
      strength: 0.65,
      enabled: true,
      image_data: "data:image/png;base64,iVBORw0KGgo=",
      blob_url: "blob:https://app.example.com/123",
      rawBytes: bytes,
      api_key: "sk-live-secret",
      adminToken: "tok-123",
      longB64: "A".repeat(160),
      badNaN: Number.NaN,
      "bad key!": "drop",
      msg: "failed with Bearer abc.def.ghi",
    });

    expect(clean).toEqual({
      view: "compare",
      strength: 0.65,
      enabled: true,
      msg: "failed with Bearer [redacted]",
    });
  });

  it("debounces trackSettingChange at 400ms and sends only the final value", () => {
    vi.useFakeTimers();
    const sent: Array<{ url: string; body: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      sent.push({ url: String(input), body: String(init?.body ?? "") });
      return new Response("{}", { status: 202 });
    });

    // Ensure sendBeacon is absent so fetch path captures payload synchronously
    Object.defineProperty(window.navigator, "sendBeacon", {
      value: undefined,
      configurable: true,
    });

    const client = createTelemetryClient({
      serviceName: "demo-app",
      enabled: true,
      debounceMs: 100, // clamped to 400ms
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    client.trackSettingChange("strength", 0.3);
    vi.advanceTimersByTime(150);
    client.trackSettingChange("strength", 0.5);
    vi.advanceTimersByTime(200);
    client.trackSettingChange("strength", 0.8);

    expect(sent).toHaveLength(0);
    vi.advanceTimersByTime(399);
    expect(sent).toHaveLength(0);
    vi.advanceTimersByTime(1);

    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("/api/telemetry");
    expect(JSON.parse(sent[0].body)).toEqual({
      action: "setting_changed",
      attributes: { setting: "strength", value: 0.8 },
    });
    client.dispose();
  });

  it("defers Sentry registration via requestIdleCallback and sends scrubbed envelope", () => {
    const idleCallbacks: Array<() => void> = [];
    const origRic = (window as unknown as { requestIdleCallback?: unknown }).requestIdleCallback;
    Object.defineProperty(window, "requestIdleCallback", {
      value: (cb: () => void) => {
        idleCallbacks.push(cb);
        return 1;
      },
      configurable: true,
    });

    const sent: Array<{ url: string; body: string }> = [];
    Object.defineProperty(window.navigator, "sendBeacon", {
      value: undefined,
      configurable: true,
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      sent.push({ url: String(input), body: String(init?.body ?? "") });
      return new Response("{}", { status: 200 });
    });

    const client = createTelemetryClient({
      serviceName: "demo-app",
      appVersion: "1.2.3",
      sentryDsn: "https://pub123@sentry.example.com/42",
      enabled: true,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const dispose = client.initIdle();
    expect(idleCallbacks).toHaveLength(1);

    // Before idle callback fires, window error listener is not attached yet
    window.dispatchEvent(new ErrorEvent("error", { message: "early boom" }));
    expect(sent).toHaveLength(0);

    // Trigger idle callback
    idleCallbacks[0]();
    window.dispatchEvent(
      new ErrorEvent("error", {
        error: new Error("Failed with Bearer supersecret123 and data:image/png;base64,AAAA=="),
      }),
    );

    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe(
      "https://sentry.example.com/api/42/envelope/?sentry_key=pub123&sentry_version=7",
    );
    const lines = sent[0].body.trim().split("\n");
    expect(lines).toHaveLength(3);
    const eventPayload = JSON.parse(lines[2]);
    expect(eventPayload.release).toBe("demo-app@1.2.3");
    expect(eventPayload.exception.values[0].value).toContain("Bearer [redacted]");
    expect(eventPayload.exception.values[0].value).toContain("[redacted-binary]");
    expect(eventPayload.exception.values[0].value).not.toContain("supersecret123");

    dispose();
    Object.defineProperty(window, "requestIdleCallback", { value: origRic, configurable: true });
  });

  it("validates Sentry DSN parsing and fail-closed Vite build guard", () => {
    const prevEnable = process.env.VITE_ENABLE_TELEMETRY;
    const prevDsn = process.env.VITE_SENTRY_DSN;
    delete process.env.VITE_ENABLE_TELEMETRY;
    delete process.env.VITE_SENTRY_DSN;

    try {
      expect(parseSentryDsn("https://abc123@sentry.example.com/7")).toEqual({
        envelopeUrl: "https://sentry.example.com/api/7/envelope/?sentry_key=abc123&sentry_version=7",
        projectId: "7",
        host: "sentry.example.com",
      });
      expect(parseSentryDsn("not-a-url")).toBeNull();
      expect(parseSentryDsn("https://sentry.example.com/7")).toBeNull();

      const plugin = wiSentryDsnGuard({ serviceName: "demo" });
      // Verify TypeScript assignability to Vite PluginOption
      const _viteAssignable: PluginOption = plugin;
      expect(_viteAssignable).toBeTruthy();

      // Dev server is never blocked
      expect(() =>
        plugin.configResolved({ command: "serve", env: { VITE_ENABLE_TELEMETRY: "1" } }),
      ).not.toThrow();

      // Build without telemetry enabled is not blocked
      expect(() =>
        plugin.configResolved({ command: "build", env: { VITE_ENABLE_TELEMETRY: "0" } }),
      ).not.toThrow();

      // Build with telemetry enabled and empty DSN throws
      expect(() =>
        plugin.configResolved({
          command: "build",
          env: { VITE_ENABLE_TELEMETRY: "1", VITE_SENTRY_DSN: "" },
        }),
      ).toThrow(/VITE_SENTRY_DSN is empty/);

      // Build with telemetry enabled and malformed DSN throws
      expect(() =>
        plugin.configResolved({
          command: "build",
          env: { VITE_ENABLE_TELEMETRY: "1", VITE_SENTRY_DSN: "invalid-dsn" },
        }),
      ).toThrow(/malformed/);

      // Build with telemetry enabled and valid DSN passes
      expect(() =>
        plugin.configResolved({
          command: "build",
          env: {
            VITE_ENABLE_TELEMETRY: "1",
            VITE_SENTRY_DSN: "https://pub@sentry.example.com/99",
          },
        }),
      ).not.toThrow();
    } finally {
      if (prevEnable === undefined) delete process.env.VITE_ENABLE_TELEMETRY;
      else process.env.VITE_ENABLE_TELEMETRY = prevEnable;
      if (prevDsn === undefined) delete process.env.VITE_SENTRY_DSN;
      else process.env.VITE_SENTRY_DSN = prevDsn;
    }
  });
});
