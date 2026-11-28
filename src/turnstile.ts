export interface TurnstileRenderOptions {
  sitekey: string;
  size?: "invisible" | "compact" | "normal";
  execution?: "render" | "execute";
  callback?: (token: string) => void;
  "error-callback"?: () => void;
  "expired-callback"?: () => void;
}

export interface TurnstileApi {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  execute: (widgetId: string) => void;
  reset?: (widgetId: string) => void;
  remove?: (widgetId: string) => void;
}

export interface TurnstileConfig {
  siteKey?: string;
  enabled?: boolean;
  allowLocalhost?: boolean;
  timeoutMs?: number;
}

export interface TurnstileClient {
  configure(config: TurnstileConfig): void;
  configure(
    siteKey: string | undefined,
    enabled: boolean,
    options?: Pick<TurnstileConfig, "allowLocalhost" | "timeoutMs">,
  ): void;
  isActive(): boolean;
  loadScript(): Promise<TurnstileApi | null>;
  acquireToken(forceFresh?: boolean): Promise<string | null>;
  reset(): void;
}

const SCRIPT_ID = "wi-turnstile-script";
const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const SCRIPT_MATCH_SELECTOR = 'script[src*="challenges.cloudflare.com/turnstile/v0/api.js"]';

interface TurnstileWindow extends Window {
  turnstile?: TurnstileApi;
}

function isLocalHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]" || h.endsWith(".local");
}

export function createTurnstileClient(
  initial: TurnstileConfig & { win?: Window } = {},
): TurnstileClient {
  let siteKey = (initial.siteKey ?? "").trim();
  let enabled = Boolean(initial.enabled);
  let allowLocalhost = Boolean(initial.allowLocalhost);
  let timeoutMs = initial.timeoutMs ?? 9000;
  let scriptPromise: Promise<TurnstileApi | null> | null = null;

  const getWin = (): TurnstileWindow | undefined =>
    (initial.win ?? (typeof window !== "undefined" ? window : undefined)) as
      | TurnstileWindow
      | undefined;

  function configure(config: TurnstileConfig): void;
  function configure(
    nextSiteKey: string | undefined,
    nextEnabled: boolean,
    opts?: Pick<TurnstileConfig, "allowLocalhost" | "timeoutMs">,
  ): void;
  function configure(
    first: TurnstileConfig | string | undefined,
    second?: boolean,
    third?: Pick<TurnstileConfig, "allowLocalhost" | "timeoutMs">,
  ): void {
    if (first && typeof first === "object") {
      if (first.siteKey !== undefined) siteKey = first.siteKey.trim();
      if (first.enabled !== undefined) enabled = Boolean(first.enabled);
      if (first.allowLocalhost !== undefined) allowLocalhost = Boolean(first.allowLocalhost);
      if (first.timeoutMs !== undefined && first.timeoutMs > 0) timeoutMs = first.timeoutMs;
      return;
    }
    const trimmed = (first ?? "").trim();
    if (trimmed) siteKey = trimmed;
    if (second !== undefined) enabled = Boolean(second);
    if (third?.allowLocalhost !== undefined) allowLocalhost = Boolean(third.allowLocalhost);
    if (third?.timeoutMs !== undefined && third.timeoutMs > 0) timeoutMs = third.timeoutMs;
  }

  const isActive = (): boolean => {
    const win = getWin();
    if (!win || !siteKey || !enabled) return false;
    if (isLocalHostname(win.location.hostname) && !allowLocalhost) return false;
    return true;
  };

  const loadScript = (): Promise<TurnstileApi | null> => {
    const win = getWin();
    const doc = win?.document;
    if (!win || !doc) return Promise.resolve(null);
    if (win.turnstile) return Promise.resolve(win.turnstile);
    if (scriptPromise) return scriptPromise;

    scriptPromise = new Promise<TurnstileApi | null>((resolve) => {
      const existing =
        (doc.getElementById(SCRIPT_ID) as HTMLScriptElement | null) ??
        (doc.querySelector(SCRIPT_MATCH_SELECTOR) as HTMLScriptElement | null);
      if (existing) {
        if (win.turnstile) {
          resolve(win.turnstile);
          return;
        }
        existing.addEventListener("load", () => resolve(win.turnstile ?? null), { once: true });
        existing.addEventListener(
          "error",
          () => {
            scriptPromise = null;
            resolve(null);
          },
          { once: true },
        );
        return;
      }

      const script = doc.createElement("script");
      script.id = SCRIPT_ID;
      script.src = SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      script.onload = () => resolve(win.turnstile ?? null);
      script.onerror = () => {
        scriptPromise = null;
        resolve(null);
      };
      doc.head.appendChild(script);
    });

    return scriptPromise;
  };

  const acquireToken = async (forceFresh = false): Promise<string | null> => {
    if (!isActive()) return null;
    const win = getWin();
    const doc = win?.document;
    if (!win || !doc) return null;

    const api = await loadScript();
    if (!api) return null;

    return new Promise<string | null>((resolve) => {
      const host = doc.createElement("div");
      host.style.position = "fixed";
      host.style.left = "-9999px";
      host.style.top = "-9999px";
      host.setAttribute("aria-hidden", "true");
      doc.body.appendChild(host);

      let settled = false;
      let widgetId = "";
      const cleanup = () => {
        try {
          if (widgetId && typeof api.remove === "function") api.remove(widgetId);
        } catch {
          // ignore cleanup failure
        }
        host.remove();
      };
      const finish = (token: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        resolve(token);
      };

      const timer = setTimeout(() => finish(null), timeoutMs);
      try {
        widgetId = api.render(host, {
          sitekey: siteKey,
          size: "invisible",
          execution: "execute",
          callback: (token) => finish(token),
          "error-callback": () => finish(null),
          "expired-callback": () => finish(null),
        });
        if (forceFresh && typeof api.reset === "function") {
          api.reset(widgetId);
        }
        api.execute(widgetId);
      } catch {
        finish(null);
      }
    });
  };

  const reset = (): void => {
    siteKey = "";
    enabled = false;
    allowLocalhost = false;
    timeoutMs = 9000;
    scriptPromise = null;
  };

  return { configure, isActive, loadScript, acquireToken, reset };
}

const defaultClient = createTurnstileClient();

export const configureTurnstile = defaultClient.configure;
export const isTurnstileActive = defaultClient.isActive;
export const loadTurnstileScript = defaultClient.loadScript;
export const acquireTurnstileToken = defaultClient.acquireToken;
export const resetTurnstileState = defaultClient.reset;
