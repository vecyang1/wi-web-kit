import { afterEach, describe, expect, it, vi } from "vitest";
import { createTurnstileClient, type TurnstileApi } from "../src/turnstile.js";

function fakeWindow(hostname: string): Window {
  return new Proxy(window, {
    get(target, prop, receiver) {
      if (prop === "location") {
        return { ...target.location, hostname };
      }
      const val = Reflect.get(target, prop, receiver);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
}

describe("wi-web-kit/turnstile", () => {
  afterEach(() => {
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    delete (window as unknown as { turnstile?: TurnstileApi }).turnstile;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("gracefully degrades on localhost or missing siteKey", async () => {
    const localClient = createTurnstileClient({
      siteKey: "0x4AAAAAAA_demo",
      enabled: true,
      win: fakeWindow("localhost"),
    });
    expect(localClient.isActive()).toBe(false);
    expect(await localClient.acquireToken()).toBeNull();

    const noKeyClient = createTurnstileClient({
      siteKey: "",
      enabled: true,
      win: fakeWindow("app.example.com"),
    });
    expect(noKeyClient.isActive()).toBe(false);
    expect(await noKeyClient.acquireToken()).toBeNull();

    // Explicit allowLocalhost activates even on localhost
    localClient.configure({ allowLocalhost: true });
    expect(localClient.isActive()).toBe(true);
  });

  it("injects the Turnstile script at most once under concurrent calls", async () => {
    const client = createTurnstileClient({
      siteKey: "0x4AAAAAAA_demo",
      enabled: true,
      win: fakeWindow("app.example.com"),
    });

    const p1 = client.loadScript();
    const p2 = client.loadScript();

    const scripts = document.head.querySelectorAll('script[src*="challenges.cloudflare.com/turnstile"]');
    expect(scripts).toHaveLength(1);

    const mockApi: TurnstileApi = {
      render: vi.fn(() => "w-1"),
      execute: vi.fn(),
      reset: vi.fn(),
      remove: vi.fn(),
    };
    (window as unknown as { turnstile?: TurnstileApi }).turnstile = mockApi;
    scripts[0].dispatchEvent(new Event("load"));

    const [a1, a2] = await Promise.all([p1, p2]);
    expect(a1).toBe(mockApi);
    expect(a2).toBe(mockApi);
  });

  it("acquires token, supports forceFresh reset, and cleans up offscreen container", async () => {
    const removeSpy = vi.fn();
    const resetSpy = vi.fn();
    let savedCb: ((t: string) => void) | undefined;

    const mockApi: TurnstileApi = {
      render: vi.fn((_container, opts) => {
        savedCb = opts.callback;
        return "widget-99";
      }),
      execute: vi.fn(() => {
        savedCb?.("cf-turnstile-token-ok");
      }),
      reset: resetSpy,
      remove: removeSpy,
    };
    (window as unknown as { turnstile?: TurnstileApi }).turnstile = mockApi;

    const client = createTurnstileClient({
      siteKey: "0x4AAAAAAA_demo",
      enabled: true,
      win: fakeWindow("app.example.com"),
    });

    const token = await client.acquireToken(true);
    expect(token).toBe("cf-turnstile-token-ok");
    expect(resetSpy).toHaveBeenCalledWith("widget-99");
    expect(removeSpy).toHaveBeenCalledWith("widget-99");
    expect(document.body.children).toHaveLength(0);
  });

  it("returns null and cleans up on timeout", async () => {
    vi.useFakeTimers();
    const removeSpy = vi.fn();
    (window as unknown as { turnstile?: TurnstileApi }).turnstile = {
      render: vi.fn(() => "widget-slow"),
      execute: vi.fn(),
      remove: removeSpy,
    };

    const client = createTurnstileClient({
      siteKey: "0x4AAAAAAA_demo",
      enabled: true,
      timeoutMs: 1500,
      win: fakeWindow("app.example.com"),
    });

    const pending = client.acquireToken();
    await vi.advanceTimersByTimeAsync(1500);
    expect(await pending).toBeNull();
    expect(removeSpy).toHaveBeenCalledWith("widget-slow");
    expect(document.body.children).toHaveLength(0);
  });
});
