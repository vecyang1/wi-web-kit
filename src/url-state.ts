export interface UrlStateCodec<T> {
  parse: (params: URLSearchParams) => T;
  serialize: (state: T) => URLSearchParams;
}

export interface ParamCodec<V> {
  defaultValue: V;
  parse: (raw: string | null) => V;
  serialize: (value: V) => string | null;
  equals?: (a: V, b: V) => boolean;
}

export type HistoryWriteMode = "push" | "replace";

export interface UrlStateSyncOptions {
  /** Key merged into history.state while preserving all existing history.state keys. */
  stateKey?: string;
  win?: Window;
}

export interface UrlStateSync<T> {
  parse(search: string): T;
  serialize(state: T): string;
  read(win?: Window): T;
  write(next: T, mode?: HistoryWriteMode, win?: Window): boolean;
  subscribe(onChange: (state: T) => void, win?: Window): () => void;
}

export function paramEnum<V extends string>(
  allowed: readonly V[],
  fallback: V,
): ParamCodec<V> {
  const valid = new Set<string>(allowed);
  return {
    defaultValue: fallback,
    parse: (raw) => {
      const v = (raw ?? "").trim();
      return valid.has(v) ? (v as V) : fallback;
    },
    serialize: (val) => (val === fallback ? null : val),
  };
}

export function paramString(
  fallback = "",
  options: { maxLength?: number; pattern?: RegExp; omitWhenDefault?: boolean } = {},
): ParamCodec<string> {
  const maxLength = options.maxLength ?? 128;
  const omitWhenDefault = options.omitWhenDefault ?? true;
  return {
    defaultValue: fallback,
    parse: (raw) => {
      if (raw === null) return fallback;
      const trimmed = raw.trim().slice(0, maxLength);
      if (options.pattern && trimmed && !options.pattern.test(trimmed)) return fallback;
      return trimmed;
    },
    serialize: (val) => {
      const trimmed = val.trim().slice(0, maxLength);
      if (omitWhenDefault && trimmed === fallback) return null;
      return trimmed;
    },
  };
}

export function paramNumber(
  fallback: number,
  options: { min?: number; max?: number; decimals?: number } = {},
): ParamCodec<number> {
  const clamp = (n: number): number => {
    let out = n;
    if (options.min !== undefined) out = Math.max(options.min, out);
    if (options.max !== undefined) out = Math.min(options.max, out);
    if (options.decimals !== undefined) {
      const factor = 10 ** options.decimals;
      out = Math.round(out * factor) / factor;
    }
    return out;
  };
  const eps = options.decimals !== undefined ? 10 ** -(options.decimals + 1) : 1e-9;
  return {
    defaultValue: fallback,
    parse: (raw) => {
      if (raw === null || raw.trim() === "") return fallback;
      const n = Number(raw);
      return Number.isFinite(n) ? clamp(n) : fallback;
    },
    serialize: (val) => {
      const clamped = clamp(val);
      if (Math.abs(clamped - fallback) <= eps) return null;
      return options.decimals !== undefined
        ? clamped.toFixed(options.decimals)
        : String(clamped);
    },
    equals: (a, b) => Math.abs(a - b) <= eps,
  };
}

export function paramBoolean(fallback: boolean): ParamCodec<boolean> {
  return {
    defaultValue: fallback,
    parse: (raw) => {
      if (raw === null) return fallback;
      const v = raw.trim().toLowerCase();
      if (v === "1" || v === "true") return true;
      if (v === "0" || v === "false") return false;
      return fallback;
    },
    serialize: (val) => (val === fallback ? null : val ? "1" : "0"),
  };
}

export function paramStringList(
  fallback: readonly string[] = [],
  options: { allowed?: readonly string[]; maxItems?: number } = {},
): ParamCodec<string[]> {
  const allowedSet = options.allowed ? new Set(options.allowed) : null;
  const maxItems = options.maxItems ?? 32;
  const normDefault = [...fallback];
  const eq = (a: string[], b: string[]) =>
    a.length === b.length && a.every((item, idx) => item === b[idx]);
  return {
    defaultValue: normDefault,
    parse: (raw) => {
      if (raw === null) return [...normDefault];
      const trimmed = raw.trim();
      if (!trimmed) return [];
      const seen = new Set<string>();
      const out: string[] = [];
      for (const token of trimmed.split(",")) {
        const item = token.trim();
        if (!item || seen.has(item)) continue;
        if (allowedSet && !allowedSet.has(item)) continue;
        seen.add(item);
        out.push(item);
        if (out.length >= maxItems) break;
      }
      return out;
    },
    serialize: (val) => (eq(val, normDefault) ? null : val.join(",")),
    equals: eq,
  };
}

export function createSchemaUrlCodec<T extends object>(
  schema: { [K in keyof T & string]: ParamCodec<T[K]> },
): UrlStateCodec<T> {
  const entries = Object.entries(schema) as Array<
    [keyof T & string, ParamCodec<T[keyof T & string]>]
  >;
  return {
    parse(params) {
      const result = {} as T;
      for (const [key, codec] of entries) {
        result[key] = codec.parse(params.get(key));
      }
      return result;
    },
    serialize(state) {
      const params = new URLSearchParams();
      for (const [key, codec] of entries) {
        const encoded = codec.serialize(state[key]);
        if (encoded !== null) params.set(key, encoded);
      }
      return params;
    },
  };
}

export function writeSearchParams(
  nextSearch: string,
  options: {
    mode?: HistoryWriteMode;
    statePatch?: Record<string, unknown>;
    win?: Window;
  } = {},
): boolean {
  const win = options.win ?? (typeof window !== "undefined" ? window : undefined);
  if (!win || !win.history) return false;
  const normalizedSearch = nextSearch
    ? nextSearch.startsWith("?")
      ? nextSearch
      : `?${nextSearch}`
    : "";
  const currentUrl = `${win.location.pathname}${win.location.search}${win.location.hash}`;
  const targetUrl = `${win.location.pathname}${normalizedSearch}${win.location.hash}`;
  if (currentUrl === targetUrl) return false;

  const existingState =
    win.history.state && typeof win.history.state === "object"
      ? (win.history.state as Record<string, unknown>)
      : {};
  const preservedState = Object.assign({}, existingState, options.statePatch ?? {});
  if (options.mode === "replace") {
    win.history.replaceState(preservedState, "", targetUrl);
  } else {
    win.history.pushState(preservedState, "", targetUrl);
  }
  return true;
}

export function subscribePopState<T>(
  parseSearch: (search: string) => T,
  onChange: (state: T) => void,
  win: Window | undefined = typeof window !== "undefined" ? window : undefined,
): () => void {
  if (!win) return () => {};
  const handler = () => onChange(parseSearch(win.location.search));
  win.addEventListener("popstate", handler);
  return () => win.removeEventListener("popstate", handler);
}

export function createUrlStateSync<T>(
  codec: UrlStateCodec<T>,
  options: UrlStateSyncOptions = {},
): UrlStateSync<T> {
  const stateKey = options.stateKey ?? "wiUrlState";
  const defaultWin = options.win;

  const resolveWin = (override?: Window): Window | undefined =>
    override ?? defaultWin ?? (typeof window !== "undefined" ? window : undefined);

  const parse = (search: string): T => {
    const clean = search.startsWith("?") ? search.slice(1) : search;
    return codec.parse(new URLSearchParams(clean));
  };

  const serialize = (state: T): string => {
    const qs = codec.serialize(state).toString();
    return qs ? `?${qs}` : "";
  };

  const read = (win?: Window): T => {
    const target = resolveWin(win);
    return parse(target?.location.search ?? "");
  };

  const write = (next: T, mode: HistoryWriteMode = "push", win?: Window): boolean =>
    writeSearchParams(serialize(next), {
      mode,
      statePatch: { [stateKey]: next },
      win: resolveWin(win),
    });

  const subscribe = (onChange: (state: T) => void, win?: Window): (() => void) =>
    subscribePopState(parse, onChange, resolveWin(win));

  return { parse, serialize, read, write, subscribe };
}
