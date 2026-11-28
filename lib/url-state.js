export function paramEnum(allowed, fallback) {
    const valid = new Set(allowed);
    return {
        defaultValue: fallback,
        parse: (raw) => {
            const v = (raw ?? "").trim();
            return valid.has(v) ? v : fallback;
        },
        serialize: (val) => (val === fallback ? null : val),
    };
}
export function paramString(fallback = "", options = {}) {
    const maxLength = options.maxLength ?? 128;
    const omitWhenDefault = options.omitWhenDefault ?? true;
    return {
        defaultValue: fallback,
        parse: (raw) => {
            if (raw === null)
                return fallback;
            const trimmed = raw.trim().slice(0, maxLength);
            if (options.pattern && trimmed && !options.pattern.test(trimmed))
                return fallback;
            return trimmed;
        },
        serialize: (val) => {
            const trimmed = val.trim().slice(0, maxLength);
            if (omitWhenDefault && trimmed === fallback)
                return null;
            return trimmed;
        },
    };
}
export function paramNumber(fallback, options = {}) {
    const clamp = (n) => {
        let out = n;
        if (options.min !== undefined)
            out = Math.max(options.min, out);
        if (options.max !== undefined)
            out = Math.min(options.max, out);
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
            if (raw === null || raw.trim() === "")
                return fallback;
            const n = Number(raw);
            return Number.isFinite(n) ? clamp(n) : fallback;
        },
        serialize: (val) => {
            const clamped = clamp(val);
            if (Math.abs(clamped - fallback) <= eps)
                return null;
            return options.decimals !== undefined
                ? clamped.toFixed(options.decimals)
                : String(clamped);
        },
        equals: (a, b) => Math.abs(a - b) <= eps,
    };
}
export function paramBoolean(fallback) {
    return {
        defaultValue: fallback,
        parse: (raw) => {
            if (raw === null)
                return fallback;
            const v = raw.trim().toLowerCase();
            if (v === "1" || v === "true")
                return true;
            if (v === "0" || v === "false")
                return false;
            return fallback;
        },
        serialize: (val) => (val === fallback ? null : val ? "1" : "0"),
    };
}
export function paramStringList(fallback = [], options = {}) {
    const allowedSet = options.allowed ? new Set(options.allowed) : null;
    const maxItems = options.maxItems ?? 32;
    const normDefault = [...fallback];
    const eq = (a, b) => a.length === b.length && a.every((item, idx) => item === b[idx]);
    return {
        defaultValue: normDefault,
        parse: (raw) => {
            if (raw === null)
                return [...normDefault];
            const trimmed = raw.trim();
            if (!trimmed)
                return [];
            const seen = new Set();
            const out = [];
            for (const token of trimmed.split(",")) {
                const item = token.trim();
                if (!item || seen.has(item))
                    continue;
                if (allowedSet && !allowedSet.has(item))
                    continue;
                seen.add(item);
                out.push(item);
                if (out.length >= maxItems)
                    break;
            }
            return out;
        },
        serialize: (val) => (eq(val, normDefault) ? null : val.join(",")),
        equals: eq,
    };
}
export function createSchemaUrlCodec(schema) {
    const entries = Object.entries(schema);
    return {
        parse(params) {
            const result = {};
            for (const [key, codec] of entries) {
                result[key] = codec.parse(params.get(key));
            }
            return result;
        },
        serialize(state) {
            const params = new URLSearchParams();
            for (const [key, codec] of entries) {
                const encoded = codec.serialize(state[key]);
                if (encoded !== null)
                    params.set(key, encoded);
            }
            return params;
        },
    };
}
export function writeSearchParams(nextSearch, options = {}) {
    const win = options.win ?? (typeof window !== "undefined" ? window : undefined);
    if (!win || !win.history)
        return false;
    const normalizedSearch = nextSearch
        ? nextSearch.startsWith("?")
            ? nextSearch
            : `?${nextSearch}`
        : "";
    const currentUrl = `${win.location.pathname}${win.location.search}${win.location.hash}`;
    const targetUrl = `${win.location.pathname}${normalizedSearch}${win.location.hash}`;
    if (currentUrl === targetUrl)
        return false;
    const existingState = win.history.state && typeof win.history.state === "object"
        ? win.history.state
        : {};
    const preservedState = Object.assign({}, existingState, options.statePatch ?? {});
    if (options.mode === "replace") {
        win.history.replaceState(preservedState, "", targetUrl);
    }
    else {
        win.history.pushState(preservedState, "", targetUrl);
    }
    return true;
}
export function subscribePopState(parseSearch, onChange, win = typeof window !== "undefined" ? window : undefined) {
    if (!win)
        return () => { };
    const handler = () => onChange(parseSearch(win.location.search));
    win.addEventListener("popstate", handler);
    return () => win.removeEventListener("popstate", handler);
}
export function createUrlStateSync(codec, options = {}) {
    const stateKey = options.stateKey ?? "wiUrlState";
    const defaultWin = options.win;
    const resolveWin = (override) => override ?? defaultWin ?? (typeof window !== "undefined" ? window : undefined);
    const parse = (search) => {
        const clean = search.startsWith("?") ? search.slice(1) : search;
        return codec.parse(new URLSearchParams(clean));
    };
    const serialize = (state) => {
        const qs = codec.serialize(state).toString();
        return qs ? `?${qs}` : "";
    };
    const read = (win) => {
        const target = resolveWin(win);
        return parse(target?.location.search ?? "");
    };
    const write = (next, mode = "push", win) => writeSearchParams(serialize(next), {
        mode,
        statePatch: { [stateKey]: next },
        win: resolveWin(win),
    });
    const subscribe = (onChange, win) => subscribePopState(parse, onChange, resolveWin(win));
    return { parse, serialize, read, write, subscribe };
}
