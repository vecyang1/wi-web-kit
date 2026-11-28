export type TelemetryScalar = string | number | boolean;
export type TelemetryAttributes = Record<string, unknown>;

export interface TelemetryPolicy {
  readonly serviceName: string;
  readonly scopeName: string;
  readonly consoleCapture: false;
  readonly advancedNetworkCapture: false;
  readonly sliderDebounceMs: number;
  readonly forbidBinaryPayloads: true;
}

export interface ParsedSentryDsn {
  envelopeUrl: string;
  projectId: string;
  host: string;
}

export interface TelemetryClientOptions {
  serviceName: string;
  appVersion?: string;
  sentryDsn?: string;
  enabled?: boolean;
  endpoint?: string;
  environment?: string;
  /** Minimum enforced floor is 400ms to prevent high-frequency slider floods. */
  debounceMs?: number;
  idleFallbackMs?: number;
  win?: Window;
  fetchImpl?: typeof fetch;
}

export interface TelemetryClient {
  readonly policy: TelemetryPolicy;
  isLiveEnabled(): boolean;
  initIdle(): () => void;
  reportException(err: unknown, context?: TelemetryAttributes): boolean;
  trackAction(action: string, attributes?: TelemetryAttributes): boolean;
  trackSettingChange(setting: string, value: TelemetryScalar): void;
  reportHandledError(
    error: unknown,
    context?: TelemetryAttributes,
    actionName?: string,
  ): void;
  dispose(): void;
}

export interface SentryDsnGuardOptions {
  enableEnvVar?: string;
  dsnEnvVar?: string;
  enabledValue?: string;
  serviceName?: string;
}

export interface ViteResolvedConfigLike {
  command: string;
  env?: Record<string, unknown>;
}

export interface WiVitePlugin {
  name: string;
  configResolved(config: ViteResolvedConfigLike): void;
}

const MIN_DEBOUNCE_MS = 400;
const MAX_ATTR_KEYS = 16;
const MAX_STRING_LEN = 128;
const ATTR_KEY_RE = /^[a-zA-Z0-9_.-]{1,40}$/;
const BLOCKED_KEY_RE =
  /(token|secret|password|passwd|authorization|cookie|api[_-]?key|credential|image|photo|blob|base64|binary|buffer|bytes|file[_-]?data|data[_-]?url)/i;
const BINARY_VALUE_RE = /^(data:|blob:)/i;
const LONG_BASE64_RE = /^[A-Za-z0-9+/]{120,}={0,2}$/;

export function createTelemetryPolicy(
  serviceName: string,
  debounceMs = MIN_DEBOUNCE_MS,
): TelemetryPolicy {
  const cleanName = serviceName.trim() || "web-app";
  const clampedDebounce = Number.isFinite(debounceMs)
    ? Math.max(MIN_DEBOUNCE_MS, Math.round(debounceMs))
    : MIN_DEBOUNCE_MS;
  return Object.freeze({
    serviceName: cleanName,
    scopeName: `${cleanName}.browser`,
    consoleCapture: false as const,
    advancedNetworkCapture: false as const,
    sliderDebounceMs: clampedDebounce,
    forbidBinaryPayloads: true as const,
  });
}

export function parseSentryDsn(dsn: string): ParsedSentryDsn | null {
  const trimmed = dsn.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const publicKey = u.username;
    const pathParts = u.pathname.split("/").filter(Boolean);
    const projectId = pathParts.pop();
    if (!publicKey || !projectId || !/^\d+$/.test(projectId)) return null;
    const prefix = pathParts.length > 0 ? `/${pathParts.join("/")}` : "";
    return {
      envelopeUrl: `${u.protocol}//${u.host}${prefix}/api/${projectId}/envelope/?sentry_key=${encodeURIComponent(publicKey)}&sentry_version=7`,
      projectId,
      host: u.host,
    };
  } catch {
    return null;
  }
}

function isBinaryObject(val: unknown): boolean {
  if (!val || typeof val !== "object") return false;
  if (val instanceof ArrayBuffer || ArrayBuffer.isView(val)) return true;
  if (typeof Blob !== "undefined" && val instanceof Blob) return true;
  return false;
}

export function scrubSensitiveText(input: string, maxLen = 240): string {
  const cleaned = input
    .replace(/data:[^\s;]+;base64,[A-Za-z0-9+/=]+/gi, "[redacted-binary]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [redacted]")
    .replace(/[A-Za-z0-9+/]{128,}={0,2}/g, "[redacted-binary]");
  return cleaned.slice(0, maxLen);
}

export function sanitizeTelemetryAttributes(
  raw?: TelemetryAttributes,
): Record<string, TelemetryScalar> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, TelemetryScalar> = {};
  let count = 0;
  for (const [key, val] of Object.entries(raw)) {
    if (count >= MAX_ATTR_KEYS) break;
    if (!ATTR_KEY_RE.test(key) || BLOCKED_KEY_RE.test(key)) continue;
    if (isBinaryObject(val)) continue;
    if (typeof val === "boolean") {
      out[key] = val;
      count += 1;
    } else if (typeof val === "number" && Number.isFinite(val)) {
      out[key] = val;
      count += 1;
    } else if (typeof val === "string") {
      const trimmed = val.trim();
      if (BINARY_VALUE_RE.test(trimmed) || LONG_BASE64_RE.test(trimmed)) continue;
      out[key] = scrubSensitiveText(trimmed, MAX_STRING_LEN);
      count += 1;
    }
  }
  return out;
}

function randomHex(len: number): string {
  const bytes = new Uint8Array(Math.ceil(len / 2));
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, len);
}

export function createTelemetryClient(options: TelemetryClientOptions): TelemetryClient {
  const policy = createTelemetryPolicy(options.serviceName, options.debounceMs);
  const appVersion = (options.appVersion ?? "0.1.0").trim() || "0.1.0";
  const endpoint = (options.endpoint ?? "/api/telemetry").trim() || "/api/telemetry";
  const environment = (options.environment ?? "production").trim() || "production";
  const enabled = Boolean(options.enabled);
  const rawDsn = (options.sentryDsn ?? "").trim();
  const idleFallbackMs = options.idleFallbackMs ?? 1200;

  let initialized = false;
  let listenersBound = false;
  let parsedSentry: ParsedSentryDsn | null | undefined;
  const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const getWin = (): Window | undefined =>
    options.win ?? (typeof window !== "undefined" ? window : undefined);

  const getFetch = (): typeof fetch | undefined =>
    options.fetchImpl ?? (typeof fetch === "function" ? fetch : undefined);

  const ensureParsedSentry = (): ParsedSentryDsn | null => {
    if (parsedSentry === undefined) {
      parsedSentry = parseSentryDsn(rawDsn);
    }
    return parsedSentry;
  };

  const dispatchPayload = (url: string, body: string, contentType: string): boolean => {
    const win = getWin();
    const nav = win?.navigator ?? (typeof navigator !== "undefined" ? navigator : undefined);
    if (nav && typeof nav.sendBeacon === "function" && typeof Blob !== "undefined") {
      try {
        return nav.sendBeacon(url, new Blob([body], { type: contentType }));
      } catch {
        // fallback to keepalive fetch
      }
    }
    const f = getFetch();
    if (!f) return false;
    try {
      const headers = contentType.includes("json")
        ? { "Content-Type": contentType }
        : undefined;
      void f(url, { method: "POST", headers, body, keepalive: true }).catch(() => {});
      return true;
    } catch {
      return false;
    }
  };

  const reportException = (err: unknown, context?: TelemetryAttributes): boolean => {
    const dsn = ensureParsedSentry();
    if (!dsn) return false;
    try {
      const rawMessage = err instanceof Error ? err.message : String(err);
      const message = scrubSensitiveText(rawMessage, 320);
      const name = err instanceof Error ? err.name : "Error";
      const eventId = randomHex(32);
      const header = JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString() });
      const itemHeader = JSON.stringify({ type: "event" });
      const payload = JSON.stringify({
        event_id: eventId,
        timestamp: Date.now() / 1000,
        platform: "javascript",
        level: "error",
        release: `${policy.serviceName}@${appVersion}`,
        environment,
        exception: { values: [{ type: name, value: message }] },
        tags: { service: policy.serviceName },
        extra: sanitizeTelemetryAttributes(context),
      });
      const body = `${header}\n${itemHeader}\n${payload}\n`;
      return dispatchPayload(dsn.envelopeUrl, body, "text/plain;charset=UTF-8");
    } catch {
      return false;
    }
  };

  const trackAction = (action: string, attributes?: TelemetryAttributes): boolean => {
    if (!enabled || !getWin()) return false;
    const cleanAction = action.trim().slice(0, 64);
    if (!cleanAction) return false;
    try {
      const payload = JSON.stringify({
        action: cleanAction,
        attributes: sanitizeTelemetryAttributes(attributes),
      });
      return dispatchPayload(endpoint, payload, "application/json");
    } catch {
      return false;
    }
  };

  const trackSettingChange = (setting: string, value: TelemetryScalar): void => {
    const win = getWin();
    if (!enabled || !win) return;
    const cleanKey = setting.trim().slice(0, 40);
    if (!cleanKey) return;
    const prev = debounceTimers.get(cleanKey);
    if (prev !== undefined) clearTimeout(prev);
    const timer = setTimeout(() => {
      debounceTimers.delete(cleanKey);
      trackAction("setting_changed", { setting: cleanKey, value });
    }, policy.sliderDebounceMs);
    debounceTimers.set(cleanKey, timer);
  };

  const reportHandledError = (
    error: unknown,
    context: TelemetryAttributes = {},
    actionName = "handled_error",
  ): void => {
    reportException(error, { action: actionName, ...context });
    trackAction("handled_error", { action_name: actionName, ...context });
  };

  const onWindowError = (ev: ErrorEvent) => {
    reportException(ev.error ?? ev.message, { source: "window.error" });
  };

  const onUnhandledRejection = (ev: PromiseRejectionEvent) => {
    reportException(ev.reason, { source: "unhandledrejection" });
  };

  const dispose = (): void => {
    for (const timer of debounceTimers.values()) {
      clearTimeout(timer);
    }
    debounceTimers.clear();
    const win = getWin();
    if (win && listenersBound) {
      win.removeEventListener("error", onWindowError);
      win.removeEventListener("unhandledrejection", onUnhandledRejection);
      listenersBound = false;
    }
    initialized = false;
  };

  const initIdle = (): (() => void) => {
    const win = getWin();
    if (initialized || !win) return dispose;
    initialized = true;

    const boot = () => {
      if (!initialized) return;
      const dsn = ensureParsedSentry();
      if (dsn && !listenersBound) {
        win.addEventListener("error", onWindowError);
        win.addEventListener("unhandledrejection", onUnhandledRejection);
        listenersBound = true;
      }
    };

    const ric = (
      win as unknown as { requestIdleCallback?: (cb: () => void) => number }
    ).requestIdleCallback;
    if (typeof ric === "function") {
      ric(boot);
    } else {
      win.setTimeout(boot, idleFallbackMs);
    }
    return dispose;
  };

  return {
    policy,
    isLiveEnabled: () => enabled,
    initIdle,
    reportException,
    trackAction,
    trackSettingChange,
    reportHandledError,
    dispose,
  };
}

/**
 * Fail-closed Vite build guard: aborts production telemetry builds
 * (`VITE_ENABLE_TELEMETRY=1`) when `VITE_SENTRY_DSN` is missing or malformed.
 */
export function wiSentryDsnGuard(options: SentryDsnGuardOptions = {}): WiVitePlugin {
  const enableEnvVar = options.enableEnvVar ?? "VITE_ENABLE_TELEMETRY";
  const dsnEnvVar = options.dsnEnvVar ?? "VITE_SENTRY_DSN";
  const enabledValue = options.enabledValue ?? "1";
  const label = options.serviceName ? ` [${options.serviceName}]` : "";

  return {
    name: "wi-sentry-dsn-guard",
    configResolved(config) {
      if (config.command !== "build") return;
      const envObj = config.env ?? {};
      const procEnv =
        typeof process !== "undefined" && process.env ? process.env : undefined;
      const rawEnable =
        procEnv && procEnv[enableEnvVar] !== undefined
          ? String(procEnv[enableEnvVar] ?? "")
          : String(envObj[enableEnvVar] ?? "");
      const rawDsn =
        procEnv && procEnv[dsnEnvVar] !== undefined
          ? String(procEnv[dsnEnvVar] ?? "")
          : String(envObj[dsnEnvVar] ?? "");

      if (rawEnable.trim() !== enabledValue) return;
      const dsn = rawDsn.trim();
      if (!dsn) {
        throw new Error(
          `Production telemetry build${label} (${enableEnvVar}=${enabledValue}) aborted: ${dsnEnvVar} is empty.`,
        );
      }
      if (!parseSentryDsn(dsn)) {
        throw new Error(
          `Production telemetry build${label} (${enableEnvVar}=${enabledValue}) aborted: ${dsnEnvVar} is malformed.`,
        );
      }
    },
  };
}
