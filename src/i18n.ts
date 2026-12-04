import { writeSearchParams } from "./url-state.js";

export const WI_I18N_VERSION = "0.7.0";

export interface LocaleMeta {
  /** Short canonical app locale id, e.g. "en", "zh", "es", "fr", "ja", "ko" */
  id: string;
  /** BCP 47 tag applied to <html lang="..."> and Intl APIs, e.g. "zh-CN", "ja-JP" */
  bcp47: string;
  /** Native-script display label shown in switcher, e.g. "简体中文", "日本語" */
  nativeLabel: string;
  /** Compact trigger label, e.g. "EN", "中文", "ES", "FR", "JA", "KO" */
  shortLabel: string;
  /** Text direction; defaults to "ltr" */
  dir?: "ltr" | "rtl";
  /** Optional prefix/alias list for normalizeLocale(), e.g. ["zh-hans", "zh-sg"] */
  aliases?: readonly string[];
}

export type TranslationDict = Record<string, unknown>;

export interface I18nLoaderContext {
  locale: string;
  namespace: string;
}

export interface LocaleChangeEvent {
  from: string;
  to: string;
  source: "init" | "user" | "popstate" | "api";
}

export interface MissingKeyEvent {
  locale: string;
  namespace: string;
  key: string;
  fellBackToDefault: boolean;
}

export interface I18nDiagnosticsSnapshot {
  version: string;
  locale: string;
  bcp47: string;
  defaultLocale: string;
  supportedLocales: readonly LocaleMeta[];
  loadedNamespaces: Record<string, string[]>;
  missingKeys: MissingKeyEvent[];
  fallbackHits: number;
  lastSwitchMs: number;
  debugActive: boolean;
}

export interface CreateI18nOptions {
  locales: readonly LocaleMeta[];
  defaultLocale: string;
  namespaces: readonly string[];
  defaultNamespace?: string;
  loadPath?: string | ((ctx: I18nLoaderContext) => string);
  loadNamespace?: (ctx: I18nLoaderContext) => Promise<TranslationDict>;
  resources?: Record<string, Record<string, TranslationDict>>;
  urlParam?: string | false;
  storageKey?: string | false;
  /** Optional cookie name synced on init/setLocale/popstate (e.g. "dr_lang"); false/omitted disables cookies. */
  cookieName?: string | false;
  /** Cookie lifetime in days when cookieName is set. Default: 365. */
  cookieMaxAgeDays?: number;
  /** Cookie SameSite attribute when cookieName is set. Default: "Lax". */
  cookieSameSite?: "Lax" | "Strict" | "None";
  allowedHtmlTags?: readonly string[];
  onLocaleChange?: (event: LocaleChangeEvent) => void;
  onMissingKey?: (event: MissingKeyEvent) => void;
  globalSnapshotKey?: string | false;
  /** Skip network fetch of defaultLocale on init() when DOM already carries default copy. Default: auto. */
  deferDefaultLoad?: boolean;
  fetchImpl?: typeof fetch;
  win?: Window;
  doc?: Document;
}

export interface I18nClient {
  init(root?: ParentNode): Promise<string>;
  getLocale(): string;
  getLocaleMeta(locale?: string): LocaleMeta;
  setLocale(
    nextLocale: string,
    opts?: { source?: "user" | "popstate" | "api"; syncUrl?: boolean; pushHistory?: boolean },
  ): Promise<string>;
  loadNamespaces(namespaces: readonly string[], locale?: string): Promise<void>;
  t(key: string, params?: Record<string, string | number | boolean | undefined>): string;
  tHtml(key: string, params?: Record<string, string | number | boolean | undefined>): string;
  formatNumber(value: number, options?: Intl.NumberFormatOptions): string;
  formatDate(value: Date | string | number, options?: Intl.DateTimeFormatOptions): string;
  bindDom(root?: ParentNode): void;
  bindSwitchers(root?: ParentNode): () => void;
  subscribe(listener: (event: LocaleChangeEvent) => void): () => void;
  getDiagnostics(): I18nDiagnosticsSnapshot;
  mountDebugHud(force?: boolean): () => void;
  destroy(): void;
}

const DEFAULT_ALLOWED_HTML_TAGS = ["span", "strong", "em", "a", "br", "code"] as const;
const SAFE_HTML_ATTRS = new Set(["class", "href", "target", "rel"]);
const DROP_SUBTREE_TAGS = new Set(["script", "style", "iframe", "object", "embed", "svg"]);
const UNSAFE_URI_RE = /^\s*(?:javascript|vbscript|data):/i;
const MAX_MISSING_KEYS = 80;

function normTag(raw: string): string {
  return raw.trim().toLowerCase().replace(/_/g, "-");
}

export function normalizeLocale(
  raw: string | null | undefined,
  locales: readonly LocaleMeta[],
  defaultLocale: string,
): string {
  if (!raw || typeof raw !== "string") return defaultLocale;
  const candidate = normTag(raw);
  if (!candidate) return defaultLocale;

  for (const l of locales) {
    if (normTag(l.id) === candidate) return l.id;
  }
  for (const l of locales) {
    if (normTag(l.bcp47) === candidate) return l.id;
  }
  for (const l of locales) {
    if (l.aliases) {
      for (const alias of l.aliases) {
        const na = normTag(alias);
        if (na === candidate || candidate.startsWith(`${na}-`)) return l.id;
      }
    }
  }
  const base = candidate.split("-")[0];
  if (base) {
    for (const l of locales) {
      if (normTag(l.id) === base || normTag(l.bcp47).split("-")[0] === base) {
        return l.id;
      }
    }
  }
  return defaultLocale;
}

export function resolveInitialLocale(opts: {
  urlSearch?: string;
  urlParam?: string | false;
  cookieValue?: string | null;
  storageValue?: string | null;
  navigatorLanguages?: readonly string[];
  locales: readonly LocaleMeta[];
  defaultLocale: string;
}): { locale: string; source: "url" | "cookie" | "storage" | "navigator" | "default" } {
  const { locales, defaultLocale } = opts;
  const paramName = opts.urlParam === false ? "" : (opts.urlParam ?? "lang");

  if (paramName && opts.urlSearch) {
    const clean = opts.urlSearch.startsWith("?") ? opts.urlSearch.slice(1) : opts.urlSearch;
    const rawUrl = new URLSearchParams(clean).get(paramName);
    if (rawUrl && rawUrl.trim()) {
      const matched = matchLocaleOrNull(rawUrl, locales);
      if (matched) return { locale: matched, source: "url" };
    }
  }

  if (opts.cookieValue && opts.cookieValue.trim()) {
    const matched = matchLocaleOrNull(opts.cookieValue, locales);
    if (matched) return { locale: matched, source: "cookie" };
  }

  if (opts.storageValue && opts.storageValue.trim()) {
    const matched = matchLocaleOrNull(opts.storageValue, locales);
    if (matched) return { locale: matched, source: "storage" };
  }

  if (Array.isArray(opts.navigatorLanguages)) {
    for (const lang of opts.navigatorLanguages) {
      const matched = matchLocaleOrNull(lang, locales);
      if (matched) return { locale: matched, source: "navigator" };
    }
  }

  return { locale: defaultLocale, source: "default" };
}

function matchLocaleOrNull(raw: string, locales: readonly LocaleMeta[]): string | null {
  const sentinel = "__wi_no_match__";
  const out = normalizeLocale(raw, locales, sentinel);
  return out === sentinel ? null : out;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function interpolate(
  template: string,
  params?: Record<string, unknown>,
  escapeValues = false,
): string {
  if (!params || !template.includes("{{")) return template;
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (match, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, key)) return match;
    const val = params[key];
    if (val === undefined || val === null) return "";
    const str = String(val);
    return escapeValues ? escapeHtml(str) : str;
  });
}

function sanitizeNode(node: Node, allowed: Set<string>, doc: Document): Node | null {
  if (node.nodeType === 3) {
    return doc.createTextNode(node.textContent ?? "");
  }
  if (node.nodeType !== 1) return null;
  const el = node as Element;
  const tag = el.tagName.toLowerCase();

  if (DROP_SUBTREE_TAGS.has(tag)) {
    return null;
  }

  if (!allowed.has(tag)) {
    const frag = doc.createDocumentFragment();
    for (const child of Array.from(el.childNodes)) {
      const safe = sanitizeNode(child, allowed, doc);
      if (safe) frag.appendChild(safe);
    }
    return frag;
  }

  const out = doc.createElement(tag);
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase();
    if (name.startsWith("on")) continue;
    const isSafeName =
      SAFE_HTML_ATTRS.has(name) || name.startsWith("data-") || name.startsWith("aria-");
    if (!isSafeName) continue;
    if (name === "href") {
      if (UNSAFE_URI_RE.test(attr.value)) continue;
    }
    out.setAttribute(attr.name, attr.value);
  }
  if (tag === "a" && out.getAttribute("target") === "_blank" && !out.getAttribute("rel")) {
    out.setAttribute("rel", "noopener noreferrer");
  }
  for (const child of Array.from(el.childNodes)) {
    const safe = sanitizeNode(child, allowed, doc);
    if (safe) out.appendChild(safe);
  }
  return out;
}

export function sanitizeLocalizedHtml(
  rawHtml: string,
  allowedTags: readonly string[] = DEFAULT_ALLOWED_HTML_TAGS,
  docRef?: Document,
): string {
  const input = String(rawHtml ?? "");
  if (!input.includes("<")) return input;
  const allowed = new Set(allowedTags.map((t) => t.toLowerCase()));
  const targetDoc = docRef ?? (typeof document !== "undefined" ? document : undefined);

  if (targetDoc && typeof targetDoc.createElement === "function") {
    const tpl = targetDoc.createElement("template");
    tpl.innerHTML = input;
    const container = targetDoc.createElement("div");
    for (const child of Array.from(tpl.content.childNodes)) {
      const safe = sanitizeNode(child, allowed, targetDoc);
      if (safe) container.appendChild(safe);
    }
    return container.innerHTML;
  }

  // Fallback for non-DOM environments
  return input
    .replace(/<(script|style|iframe|object|embed|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<\/?([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g, (full, tagName: string, attrs: string) => {
      const tag = tagName.toLowerCase();
      if (!allowed.has(tag)) return "";
      if (full.startsWith("</")) return `</${tag}>`;
      const cleanAttrs = attrs.replace(
        /\s+([a-zA-Z0-9:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g,
        (_m, aName: string, v1?: string, v2?: string, v3?: string) => {
          const n = aName.toLowerCase();
          const v = v1 ?? v2 ?? v3 ?? "";
          if (n.startsWith("on")) return "";
          if (!SAFE_HTML_ATTRS.has(n) && !n.startsWith("data-") && !n.startsWith("aria-")) {
            return "";
          }
          if (n === "href" && UNSAFE_URI_RE.test(v)) return "";
          return ` ${n}="${escapeHtml(v)}"`;
        },
      );
      return `<${tag}${cleanAttrs}>`;
    });
}

function getNestedValue(dict: TranslationDict | undefined, dottedKey: string): string | undefined {
  if (!dict || typeof dict !== "object") return undefined;
  const direct = dict[dottedKey];
  if (typeof direct === "string") return direct;
  const parts = dottedKey.split(".");
  let cursor: unknown = dict;
  for (const part of parts) {
    if (!cursor || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return typeof cursor === "string" ? cursor : undefined;
}

function parseKeyAndNs(rawKey: string, defaultNs: string): { ns: string; key: string; explicitNs: boolean } {
  const idx = rawKey.indexOf(":");
  if (idx > 0) {
    return { ns: rawKey.slice(0, idx), key: rawKey.slice(idx + 1), explicitNs: true };
  }
  return { ns: defaultNs, key: rawKey, explicitNs: false };
}

interface ElementSnapshot {
  text?: string;
  html?: string;
  attrs?: Record<string, string | null>;
}

export function createI18n(options: CreateI18nOptions): I18nClient {
  const locales = options.locales;
  if (!locales || locales.length === 0) {
    throw new Error("createI18n requires at least one locale in options.locales");
  }
  const defaultLocale = normalizeLocale(options.defaultLocale, locales, locales[0].id);
  const namespaces = [...options.namespaces];
  const defaultNamespace = options.defaultNamespace ?? namespaces[0] ?? "common";
  const urlParam = options.urlParam === false ? false : (options.urlParam ?? "lang");
  const storageKey = options.storageKey === false ? false : (options.storageKey ?? "wi_lang");
  const cookieName =
    typeof options.cookieName === "string" && options.cookieName.trim()
      ? options.cookieName.trim()
      : false;
  const cookieMaxAgeSec =
    typeof options.cookieMaxAgeDays === "number" &&
    Number.isFinite(options.cookieMaxAgeDays) &&
    options.cookieMaxAgeDays > 0
      ? Math.max(1, Math.floor(options.cookieMaxAgeDays * 86400))
      : 365 * 86400;
  const cookieSameSite =
    options.cookieSameSite === "Strict" || options.cookieSameSite === "None"
      ? options.cookieSameSite
      : "Lax";
  const allowedHtmlTags = options.allowedHtmlTags ?? DEFAULT_ALLOWED_HTML_TAGS;
  const globalSnapshotKey =
    options.globalSnapshotKey === false ? false : (options.globalSnapshotKey ?? "__WI_I18N__");

  const getWin = (): Window | undefined =>
    options.win ?? (typeof window !== "undefined" ? window : undefined);
  const getDoc = (): Document | undefined =>
    options.doc ?? (typeof document !== "undefined" ? document : undefined);

  const localeMap = new Map<string, LocaleMeta>();
  for (const loc of locales) localeMap.set(loc.id, loc);

  const store = new Map<string, Map<string, TranslationDict>>();
  const inflight = new Map<string, Promise<void>>();
  const pluralCache = new Map<string, Intl.PluralRules>();
  const listeners = new Set<(ev: LocaleChangeEvent) => void>();
  const domSnapshots = new WeakMap<Element, ElementSnapshot>();
  let titleSnapshot: string | null = null;
  let descSnapshot: string | null = null;

  if (options.resources) {
    for (const [loc, nsMap] of Object.entries(options.resources)) {
      const normLoc = normalizeLocale(loc, locales, loc);
      const bucket = store.get(normLoc) ?? new Map<string, TranslationDict>();
      for (const [ns, dict] of Object.entries(nsMap)) {
        bucket.set(ns, dict);
      }
      store.set(normLoc, bucket);
    }
  }

  let currentLocale = defaultLocale;
  let missingKeys: MissingKeyEvent[] = [];
  let missingSet = new Set<string>();
  let fallbackHits = 0;
  let lastSwitchMs = 0;
  let debugActive = false;
  let outlineMissing = false;
  let boundRoot: ParentNode | undefined;
  let unsubPopState: (() => void) | null = null;
  let unsubSwitchers: (() => void) | null = null;
  let hudEl: HTMLElement | null = null;
  let initialized = false;

  const getLocaleMeta = (loc?: string): LocaleMeta => {
    const id = loc ? normalizeLocale(loc, locales, defaultLocale) : currentLocale;
    return localeMap.get(id) ?? localeMap.get(defaultLocale) ?? locales[0];
  };

  const getPluralRules = (bcp47: string): Intl.PluralRules | null => {
    let pr = pluralCache.get(bcp47);
    if (!pr && typeof Intl !== "undefined" && typeof Intl.PluralRules === "function") {
      try {
        pr = new Intl.PluralRules(bcp47);
        pluralCache.set(bcp47, pr);
      } catch {
        return null;
      }
    }
    return pr ?? null;
  };

  const readStorage = (): string | null => {
    if (!storageKey) return null;
    try {
      return getWin()?.localStorage?.getItem(storageKey) ?? null;
    } catch {
      return null;
    }
  };

  const writeStorage = (loc: string): void => {
    if (!storageKey) return;
    try {
      getWin()?.localStorage?.setItem(storageKey, loc);
    } catch {
      // Ignore storage errors (private browsing / quota)
    }
  };

  const readCookie = (): string | null => {
    if (!cookieName) return null;
    try {
      const raw = getDoc()?.cookie;
      if (!raw) return null;
      for (const part of raw.split(";")) {
        const eq = part.indexOf("=");
        if (eq <= 0) continue;
        if (part.slice(0, eq).trim() === cookieName) {
          return decodeURIComponent(part.slice(eq + 1).trim());
        }
      }
      return null;
    } catch {
      return null;
    }
  };

  const writeCookie = (loc: string): void => {
    if (!cookieName) return;
    try {
      const doc = getDoc();
      if (!doc) return;
      const secure =
        cookieSameSite === "None" || getWin()?.location?.protocol === "https:" ? "; Secure" : "";
      doc.cookie = `${cookieName}=${encodeURIComponent(loc)}; Path=/; Max-Age=${cookieMaxAgeSec}; SameSite=${cookieSameSite}${secure}`;
    } catch {
      // Ignore cookie write errors
    }
  };

  const applyHtmlLang = (loc: string): void => {
    const doc = getDoc();
    if (!doc?.documentElement) return;
    const meta = getLocaleMeta(loc);
    doc.documentElement.setAttribute("lang", meta.bcp47);
    doc.documentElement.setAttribute("dir", meta.dir ?? "ltr");
    doc.documentElement.removeAttribute("data-i18n-pending");
  };

  const loadSingleNamespace = async (loc: string, ns: string): Promise<void> => {
    const bucket = store.get(loc);
    if (bucket?.has(ns)) return;

    const key = `${loc}:${ns}`;
    const existing = inflight.get(key);
    if (existing) return existing;

    const job = (async () => {
      try {
        let dict: TranslationDict | null = null;
        if (options.loadNamespace) {
          dict = await options.loadNamespace({ locale: loc, namespace: ns });
        } else if (options.loadPath) {
          const url =
            typeof options.loadPath === "function"
              ? options.loadPath({ locale: loc, namespace: ns })
              : options.loadPath.replace(/\{\{lng\}\}|\{\{locale\}\}/g, loc).replace(/\{\{ns\}\}|\{\{namespace\}\}/g, ns);
          const doFetch = options.fetchImpl ?? (typeof fetch === "function" ? fetch : undefined);
          if (doFetch) {
            const res = await doFetch(url, { headers: { Accept: "application/json" } });
            if (res.ok) {
              dict = (await res.json()) as TranslationDict;
            }
          }
        }
        if (dict && typeof dict === "object") {
          const target = store.get(loc) ?? new Map<string, TranslationDict>();
          target.set(ns, dict);
          store.set(loc, target);
        }
      } catch {
        // Swallow network failure; graceful fallback applies
      } finally {
        inflight.delete(key);
      }
    })();

    inflight.set(key, job);
    return job;
  };

  const loadNamespaces = async (nsList: readonly string[], loc?: string): Promise<void> => {
    const target = loc ? normalizeLocale(loc, locales, defaultLocale) : currentLocale;
    await Promise.all(nsList.map((ns) => loadSingleNamespace(target, ns)));
  };

  const recordMissing = (ns: string, key: string, fellBackToDefault: boolean): void => {
    const sig = `${currentLocale}:${ns}:${key}`;
    if (fellBackToDefault) fallbackHits += 1;
    if (missingSet.has(sig)) return;
    missingSet.add(sig);
    const ev: MissingKeyEvent = { locale: currentLocale, namespace: ns, key, fellBackToDefault };
    if (missingKeys.length < MAX_MISSING_KEYS) {
      missingKeys.push(ev);
    }
    options.onMissingKey?.(ev);
  };

  const lookupInLocale = (
    loc: string,
    ns: string,
    key: string,
    explicitNs: boolean,
    count?: number,
  ): string | undefined => {
    const bucket = store.get(loc);
    if (!bucket) return undefined;
    const nsCandidates = explicitNs
      ? [ns]
      : [ns, ...namespaces.filter((candidate) => candidate !== ns)];

    const suffixCandidates: string[] = [];
    if (typeof count === "number" && Number.isFinite(count)) {
      const pr = getPluralRules(getLocaleMeta(loc).bcp47);
      const cat = pr ? pr.select(count) : count === 1 ? "one" : "other";
      if (count === 0) suffixCandidates.push(`${key}_zero`);
      suffixCandidates.push(`${key}_${cat}`);
      if (cat !== "other") suffixCandidates.push(`${key}_other`);
      suffixCandidates.push(key);
    } else {
      suffixCandidates.push(key);
    }

    for (const candidateNs of nsCandidates) {
      const dict = bucket.get(candidateNs);
      if (!dict) continue;
      for (const candidateKey of suffixCandidates) {
        const val = getNestedValue(dict, candidateKey);
        if (val !== undefined) return val;
      }
    }
    return undefined;
  };

  const resolveRaw = (
    rawKey: string,
    params?: Record<string, string | number | boolean | undefined>,
  ): { value: string; missing: boolean } => {
    const { ns, key, explicitNs } = parseKeyAndNs(rawKey, defaultNamespace);
    const count = typeof params?.count === "number" ? params.count : undefined;

    const primary = lookupInLocale(currentLocale, ns, key, explicitNs, count);
    if (primary !== undefined) {
      return { value: primary, missing: false };
    }

    if (currentLocale !== defaultLocale) {
      const fallback = lookupInLocale(defaultLocale, ns, key, explicitNs, count);
      if (fallback !== undefined) {
        recordMissing(ns, key, true);
        return { value: fallback, missing: true };
      }
    }

    const defaultVal = typeof params?.defaultValue === "string" ? params.defaultValue : undefined;
    if (defaultVal !== undefined) {
      if (store.get(currentLocale)?.size) {
        recordMissing(ns, key, false);
      }
      return { value: defaultVal, missing: true };
    }

    if (store.get(currentLocale)?.size || currentLocale !== defaultLocale) {
      recordMissing(ns, key, false);
    }
    return { value: rawKey, missing: true };
  };

  const t = (
    rawKey: string,
    params?: Record<string, string | number | boolean | undefined>,
  ): string => {
    const { value } = resolveRaw(rawKey, params);
    return interpolate(value, params, false);
  };

  const tHtml = (
    rawKey: string,
    params?: Record<string, string | number | boolean | undefined>,
  ): string => {
    const { value } = resolveRaw(rawKey, params);
    const interpolated = interpolate(value, params, true);
    return sanitizeLocalizedHtml(interpolated, allowedHtmlTags, getDoc());
  };

  const formatNumber = (value: number, fmtOpts?: Intl.NumberFormatOptions): string => {
    try {
      return new Intl.NumberFormat(getLocaleMeta().bcp47, fmtOpts).format(value);
    } catch {
      return String(value);
    }
  };

  const formatDate = (
    value: Date | string | number,
    fmtOpts?: Intl.DateTimeFormatOptions,
  ): string => {
    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) return String(value ?? "");
    try {
      return new Intl.DateTimeFormat(getLocaleMeta().bcp47, fmtOpts).format(d);
    } catch {
      return d.toISOString().slice(0, 10);
    }
  };

  const markMissingOutline = (el: Element, key: string | null): void => {
    const htmlEl = el as HTMLElement;
    if (outlineMissing && key) {
      htmlEl.style.outline = "2px dashed var(--color-warn-ink, #b45309)";
      htmlEl.setAttribute("data-i18n-missing", key);
    } else if (htmlEl.hasAttribute("data-i18n-missing")) {
      htmlEl.style.outline = "";
      htmlEl.removeAttribute("data-i18n-missing");
    }
  };

  const parseParamsAttr = (el: Element): Record<string, string | number | boolean | undefined> | undefined => {
    const raw = el.getAttribute("data-i18n-params");
    if (!raw) return undefined;
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : undefined;
    } catch {
      return undefined;
    }
  };

  const syncSwitcherUi = (root: ParentNode): void => {
    const meta = getLocaleMeta();
    for (const sw of Array.from(root.querySelectorAll("[data-lang-switcher]"))) {
      const cur = sw.querySelector("[data-lang-current]");
      if (cur) cur.textContent = meta.shortLabel;
      for (const opt of Array.from(sw.querySelectorAll("[data-lang-option]"))) {
        const val = opt.getAttribute("data-lang-option");
        opt.setAttribute("aria-selected", val === currentLocale ? "true" : "false");
      }
    }
  };

  const bindDom = (root?: ParentNode): void => {
    const doc = getDoc();
    const target: ParentNode | undefined = root ?? boundRoot ?? doc;
    if (!target) return;
    boundRoot = target;
    const isDefaultNoDict =
      currentLocale === defaultLocale && !(store.get(defaultLocale)?.size);

    if (doc?.documentElement) {
      const titleKey = doc.documentElement.getAttribute("data-i18n-title");
      if (titleKey) {
        if (titleSnapshot === null && currentLocale === defaultLocale) {
          titleSnapshot = doc.title;
        }
        if (isDefaultNoDict && titleSnapshot !== null) {
          doc.title = titleSnapshot;
        } else {
          const res = resolveRaw(titleKey);
          if (!res.missing || titleSnapshot === null) {
            doc.title = res.value;
            const ogTitle = doc.querySelector('meta[property="og:title"]');
            if (ogTitle) ogTitle.setAttribute("content", res.value);
          } else if (currentLocale === defaultLocale) {
            doc.title = titleSnapshot;
          }
        }
      }

      const descKey = doc.documentElement.getAttribute("data-i18n-description");
      if (descKey) {
        const metaDesc = doc.querySelector('meta[name="description"]');
        if (descSnapshot === null && currentLocale === defaultLocale && metaDesc) {
          descSnapshot = metaDesc.getAttribute("content") ?? "";
        }
        if (isDefaultNoDict && descSnapshot !== null && metaDesc) {
          metaDesc.setAttribute("content", descSnapshot);
        } else {
          const res = resolveRaw(descKey);
          if (!res.missing && metaDesc) {
            metaDesc.setAttribute("content", res.value);
            const ogDesc = doc.querySelector('meta[property="og:description"]');
            if (ogDesc) ogDesc.setAttribute("content", res.value);
          } else if (currentLocale === defaultLocale && descSnapshot !== null && metaDesc) {
            metaDesc.setAttribute("content", descSnapshot);
          }
        }
      }
    }

    for (const el of Array.from(target.querySelectorAll("[data-i18n]"))) {
      const key = el.getAttribute("data-i18n");
      if (!key) continue;
      let snap = domSnapshots.get(el);
      if (!snap && currentLocale === defaultLocale) {
        snap = { text: el.textContent ?? "" };
        domSnapshots.set(el, snap);
      }
      if (isDefaultNoDict) {
        if (snap?.text !== undefined) el.textContent = snap.text;
        markMissingOutline(el, null);
        continue;
      }
      const params = parseParamsAttr(el);
      const res = resolveRaw(key, params);
      if (res.missing && currentLocale === defaultLocale && snap?.text !== undefined) {
        el.textContent = snap.text;
        markMissingOutline(el, null);
      } else {
        el.textContent = interpolate(res.value, params, false);
        markMissingOutline(el, res.missing ? key : null);
      }
    }

    for (const el of Array.from(target.querySelectorAll("[data-i18n-html]"))) {
      const key = el.getAttribute("data-i18n-html");
      if (!key) continue;
      let snap = domSnapshots.get(el);
      if (!snap && currentLocale === defaultLocale) {
        snap = { html: el.innerHTML };
        domSnapshots.set(el, snap);
      }
      if (isDefaultNoDict) {
        if (snap?.html !== undefined) el.innerHTML = snap.html;
        markMissingOutline(el, null);
        continue;
      }
      const params = parseParamsAttr(el);
      const res = resolveRaw(key, params);
      if (res.missing && currentLocale === defaultLocale && snap?.html !== undefined) {
        el.innerHTML = snap.html;
        markMissingOutline(el, null);
      } else {
        el.innerHTML = sanitizeLocalizedHtml(
          interpolate(res.value, params, true),
          allowedHtmlTags,
          doc,
        );
        markMissingOutline(el, res.missing ? key : null);
      }
    }

    for (const el of Array.from(target.querySelectorAll("[data-i18n-attr]"))) {
      const spec = el.getAttribute("data-i18n-attr");
      if (!spec) continue;
      const pairs = spec
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean);
      let snap = domSnapshots.get(el);
      if (!snap && currentLocale === defaultLocale) {
        const attrs: Record<string, string | null> = {};
        for (const pair of pairs) {
          const attrName = pair.slice(0, pair.indexOf(":")).trim();
          if (attrName) attrs[attrName] = el.getAttribute(attrName);
        }
        snap = { attrs };
        domSnapshots.set(el, snap);
      }
      const params = parseParamsAttr(el);
      for (const pair of pairs) {
        const firstColon = pair.indexOf(":");
        if (firstColon <= 0) continue;
        const attrName = pair.slice(0, firstColon).trim();
        const key = pair.slice(firstColon + 1).trim();
        if (!attrName || !key) continue;
        if (isDefaultNoDict) {
          const orig = snap?.attrs?.[attrName];
          if (orig !== undefined && orig !== null) el.setAttribute(attrName, orig);
          continue;
        }
        const res = resolveRaw(key, params);
        if (res.missing && currentLocale === defaultLocale && snap?.attrs?.[attrName] != null) {
          el.setAttribute(attrName, snap.attrs[attrName]!);
        } else if (!res.missing || snap?.attrs?.[attrName] == null) {
          el.setAttribute(attrName, interpolate(res.value, params, false));
        }
      }
    }

    syncSwitcherUi(target);
    if (hudEl) renderHud();
  };

  const syncUrlLocale = (loc: string, pushHistory: boolean): void => {
    if (!urlParam) return;
    const win = getWin();
    if (!win) return;
    const params = new URLSearchParams(win.location.search);
    if (loc === defaultLocale) {
      params.delete(urlParam);
    } else {
      params.set(urlParam, loc);
    }
    const qs = params.toString();
    writeSearchParams(qs ? `?${qs}` : "", {
      mode: pushHistory ? "push" : "replace",
      statePatch: { [urlParam]: loc },
      win,
    });
  };

  const getDiagnostics = (): I18nDiagnosticsSnapshot => {
    const loaded: Record<string, string[]> = {};
    for (const [loc, bucket] of store.entries()) {
      loaded[loc] = Array.from(bucket.keys()).sort();
    }
    const meta = getLocaleMeta();
    return {
      version: WI_I18N_VERSION,
      locale: currentLocale,
      bcp47: meta.bcp47,
      defaultLocale,
      supportedLocales: locales,
      loadedNamespaces: loaded,
      missingKeys: [...missingKeys],
      fallbackHits,
      lastSwitchMs,
      debugActive,
    };
  };

  const renderHud = (): void => {
    if (!hudEl) return;
    const doc = getDoc();
    if (!doc) return;
    const diag = getDiagnostics();
    const loadedList = (diag.loadedNamespaces[diag.locale] ?? []).join(", ") || "snapshot";
    hudEl.textContent = "";

    const header = doc.createElement("div");
    header.className = "wi-i18n-hud-head";
    const title = doc.createElement("strong");
    title.textContent = `i18n ${diag.locale} (${diag.bcp47})`;
    const closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "wi-i18n-hud-close";
    closeBtn.textContent = "Close";
    closeBtn.addEventListener("click", () => {
      debugActive = false;
      outlineMissing = false;
      if (hudEl) {
        hudEl.remove();
        hudEl = null;
      }
      const win = getWin();
      if (win) {
        const params = new URLSearchParams(win.location.search);
        if (params.has("i18n_debug")) {
          params.delete("i18n_debug");
          const qs = params.toString();
          writeSearchParams(qs ? `?${qs}` : "", { mode: "replace", win });
        }
      }
      if (boundRoot) bindDom(boundRoot);
    });
    header.append(title, closeBtn);

    const metaLine = doc.createElement("div");
    metaLine.className = "wi-i18n-hud-meta";
    metaLine.textContent = `ns: ${loadedList} | missing: ${diag.missingKeys.length} | fallback: ${diag.fallbackHits} | ${diag.lastSwitchMs}ms`;

    const btnRow = doc.createElement("div");
    btnRow.className = "wi-i18n-hud-actions";
    for (const loc of locales) {
      const b = doc.createElement("button");
      b.type = "button";
      b.className = loc.id === diag.locale ? "wi-i18n-hud-btn is-active" : "wi-i18n-hud-btn";
      b.textContent = loc.shortLabel;
      b.addEventListener("click", () => {
        void setLocale(loc.id, { source: "user" });
      });
      btnRow.appendChild(b);
    }

    const outlineBtn = doc.createElement("button");
    outlineBtn.type = "button";
    outlineBtn.className = outlineMissing ? "wi-i18n-hud-toggle is-active" : "wi-i18n-hud-toggle";
    outlineBtn.textContent = outlineMissing ? "Hide missing outline" : "Outline missing keys";
    outlineBtn.addEventListener("click", () => {
      outlineMissing = !outlineMissing;
      if (boundRoot) bindDom(boundRoot);
      renderHud();
    });

    hudEl.append(header, metaLine, btnRow, outlineBtn);
  };

  const mountDebugHud = (force?: boolean): (() => void) => {
    const doc = getDoc();
    if (!doc?.body) return () => {};
    if (force === false) {
      debugActive = false;
      outlineMissing = false;
      if (hudEl) {
        hudEl.remove();
        hudEl = null;
      }
      return () => {};
    }
    debugActive = true;
    if (!hudEl) {
      hudEl = doc.createElement("aside");
      hudEl.className = "wi-i18n-hud";
      hudEl.setAttribute("data-wi-i18n-hud", "1");
      hudEl.setAttribute("aria-label", "Localization diagnostics");
      doc.body.appendChild(hudEl);
    }
    renderHud();
    return () => {
      debugActive = false;
      outlineMissing = false;
      if (hudEl) {
        hudEl.remove();
        hudEl = null;
      }
    };
  };

  const exposeGlobalSnapshot = (): void => {
    if (!globalSnapshotKey) return;
    const win = getWin() as (Window & Record<string, unknown>) | undefined;
    if (!win) return;
    win[globalSnapshotKey] = {
      version: WI_I18N_VERSION,
      getLocale: () => currentLocale,
      getLocaleMeta,
      getDiagnostics,
      setLocale,
      mountDebugHud,
    };
  };

  const setLocale = async (
    nextLocale: string,
    opts?: { source?: "user" | "popstate" | "api"; syncUrl?: boolean; pushHistory?: boolean },
  ): Promise<string> => {
    const started = typeof performance !== "undefined" ? performance.now() : Date.now();
    const target = normalizeLocale(nextLocale, locales, defaultLocale);
    const prev = currentLocale;
    const source = opts?.source ?? "api";

    // Ensure target namespaces loaded (skip fetch only when switching back to defaultLocale with DOM snapshots)
    const needsDefaultFetch =
      target === defaultLocale &&
      !(store.get(defaultLocale)?.size) &&
      titleSnapshot === null &&
      !(boundRoot && boundRoot.querySelector("[data-i18n]") && domSnapshots.has(boundRoot.querySelector("[data-i18n]")!));

    if (target !== defaultLocale || needsDefaultFetch) {
      await loadNamespaces(namespaces, target);
    }

    currentLocale = target;
    missingKeys = [];
    missingSet = new Set();
    fallbackHits = 0;

    applyHtmlLang(target);
    if (source === "user" || source === "api" || source === "popstate") {
      writeStorage(target);
      writeCookie(target);
    }
    if (opts?.syncUrl !== false && source !== "popstate") {
      syncUrlLocale(target, opts?.pushHistory ?? source === "user");
    }

    if (boundRoot) bindDom(boundRoot);
    const ended = typeof performance !== "undefined" ? performance.now() : Date.now();
    lastSwitchMs = Math.max(0, Math.round(ended - started));
    exposeGlobalSnapshot();
    if (hudEl) renderHud();

    if (prev !== target) {
      const ev: LocaleChangeEvent = { from: prev, to: target, source };
      options.onLocaleChange?.(ev);
      for (const fn of listeners) {
        try {
          fn(ev);
        } catch {
          // Isolate listener errors
        }
      }
    }

    return target;
  };

  const bindSwitchers = (root?: ParentNode): (() => void) => {
    const doc = getDoc();
    const target = root ?? boundRoot ?? doc;
    if (!target || !doc) return () => {};
    if (unsubSwitchers) {
      unsubSwitchers();
      unsubSwitchers = null;
    }

    const cleanups: Array<() => void> = [];
    const switchers = Array.from(target.querySelectorAll<HTMLElement>("[data-lang-switcher]"));

    const closeAll = () => {
      for (const sw of switchers) {
        const trigger = sw.querySelector<HTMLButtonElement>("[aria-haspopup]");
        const menu = sw.querySelector<HTMLElement>('[role="listbox"]');
        if (trigger) trigger.setAttribute("aria-expanded", "false");
        if (menu) menu.hidden = true;
      }
    };

    for (const sw of switchers) {
      const trigger = sw.querySelector<HTMLButtonElement>("[aria-haspopup]");
      const menu = sw.querySelector<HTMLElement>('[role="listbox"]');
      const opts = Array.from(sw.querySelectorAll<HTMLElement>("[data-lang-option]"));
      if (!trigger || !menu) continue;

      const openMenu = (focusSelected = false) => {
        closeAll();
        trigger.setAttribute("aria-expanded", "true");
        menu.hidden = false;
        if (focusSelected) {
          const active = opts.find((o) => o.getAttribute("data-lang-option") === currentLocale) ?? opts[0];
          active?.focus();
        }
      };

      const onTriggerClick = (e: Event) => {
        e.stopPropagation();
        if (menu.hidden) openMenu(false);
        else closeAll();
      };

      const onTriggerKeydown = (e: KeyboardEvent) => {
        if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openMenu(true);
        } else if (e.key === "Escape") {
          closeAll();
        }
      };

      const onMenuKeydown = (e: KeyboardEvent) => {
        const idx = opts.indexOf(doc.activeElement as HTMLElement);
        if (e.key === "ArrowDown") {
          e.preventDefault();
          opts[(idx + 1 + opts.length) % opts.length]?.focus();
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          opts[(idx - 1 + opts.length) % opts.length]?.focus();
        } else if (e.key === "Escape") {
          e.preventDefault();
          closeAll();
          trigger.focus();
        } else if (e.key === "Enter" || e.key === " ") {
          const active = doc.activeElement as HTMLElement | null;
          const loc = active?.getAttribute("data-lang-option");
          if (loc) {
            e.preventDefault();
            closeAll();
            trigger.focus();
            void setLocale(loc, { source: "user" });
          }
        }
      };

      trigger.addEventListener("click", onTriggerClick);
      trigger.addEventListener("keydown", onTriggerKeydown);
      menu.addEventListener("keydown", onMenuKeydown);
      cleanups.push(() => {
        trigger.removeEventListener("click", onTriggerClick);
        trigger.removeEventListener("keydown", onTriggerKeydown);
        menu.removeEventListener("keydown", onMenuKeydown);
      });

      for (const opt of opts) {
        const onOptClick = (e: Event) => {
          e.stopPropagation();
          const loc = opt.getAttribute("data-lang-option");
          closeAll();
          trigger.focus();
          if (loc) void setLocale(loc, { source: "user" });
        };
        opt.addEventListener("click", onOptClick);
        cleanups.push(() => opt.removeEventListener("click", onOptClick));
      }
    }

    const onDocClick = (e: Event) => {
      const node = e.target as Node | null;
      if (!node || !switchers.some((sw) => sw.contains(node))) {
        closeAll();
      }
    };
    doc.addEventListener("click", onDocClick);
    cleanups.push(() => doc.removeEventListener("click", onDocClick));

    syncSwitcherUi(target);
    const cleanup = () => {
      for (const fn of cleanups) fn();
    };
    unsubSwitchers = cleanup;
    return cleanup;
  };

  const init = async (root?: ParentNode): Promise<string> => {
    const win = getWin();
    const doc = getDoc();
    boundRoot = root ?? doc;

    const resolved = resolveInitialLocale({
      urlSearch: win?.location?.search ?? "",
      urlParam,
      cookieValue: readCookie(),
      storageValue: readStorage(),
      navigatorLanguages:
        win?.navigator?.languages && win.navigator.languages.length > 0
          ? win.navigator.languages
          : win?.navigator?.language
            ? [win.navigator.language]
            : [],
      locales,
      defaultLocale,
    });

    currentLocale = resolved.locale;
    if (cookieName) {
      writeCookie(currentLocale);
    }

    const hasDomBindings = Boolean(boundRoot?.querySelector?.("[data-i18n],[data-i18n-html]"));
    const shouldDeferDefault =
      options.deferDefaultLoad ??
      Boolean(
        currentLocale === defaultLocale &&
          options.loadPath &&
          !options.loadNamespace &&
          hasDomBindings &&
          !(store.get(defaultLocale)?.size),
      );

    if (currentLocale !== defaultLocale || !shouldDeferDefault) {
      await loadNamespaces(namespaces, currentLocale);
    }

    applyHtmlLang(currentLocale);
    if (boundRoot) {
      bindDom(boundRoot);
      bindSwitchers(boundRoot);
    }

    if (urlParam && win) {
      if (win.history && typeof win.history.replaceState === "function") {
        const existingState =
          win.history.state && typeof win.history.state === "object"
            ? (win.history.state as Record<string, unknown>)
            : {};
        if (existingState[urlParam] !== currentLocale) {
          const currentHref = `${win.location.pathname}${win.location.search}${win.location.hash}`;
          win.history.replaceState(
            Object.assign({}, existingState, { [urlParam]: currentLocale }),
            "",
            currentHref,
          );
        }
      }

      if (!unsubPopState) {
        const onPopState = (ev: PopStateEvent) => {
          const search = win.location.search ?? "";
          const clean = search.startsWith("?") ? search.slice(1) : search;
          const urlVal = new URLSearchParams(clean).get(urlParam);
          let nextLoc = urlVal && urlVal.trim() ? matchLocaleOrNull(urlVal, locales) : null;

          if (!nextLoc) {
            const evState =
              ev?.state && typeof ev.state === "object"
                ? (ev.state as Record<string, unknown>)
                : win.history?.state && typeof win.history.state === "object"
                  ? (win.history.state as Record<string, unknown>)
                  : null;
            const stateVal = evState?.[urlParam];
            if (typeof stateVal === "string" && stateVal.trim()) {
              nextLoc = matchLocaleOrNull(stateVal, locales);
            }
          }

          const resolvedPop = nextLoc ?? defaultLocale;
          if (resolvedPop !== currentLocale) {
            void setLocale(resolvedPop, { source: "popstate", syncUrl: false });
          } else {
            writeStorage(resolvedPop);
            writeCookie(resolvedPop);
          }
        };
        win.addEventListener("popstate", onPopState);
        unsubPopState = () => win.removeEventListener("popstate", onPopState);
      }
    }

    if (win) {
      const qp = new URLSearchParams(win.location?.search ?? "");
      if (qp.get("i18n_debug") === "1") {
        mountDebugHud(true);
      }
    }

    initialized = true;
    exposeGlobalSnapshot();
    return currentLocale;
  };

  const subscribe = (listener: (event: LocaleChangeEvent) => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  const destroy = (): void => {
    if (unsubPopState) {
      unsubPopState();
      unsubPopState = null;
    }
    if (unsubSwitchers) {
      unsubSwitchers();
      unsubSwitchers = null;
    }
    if (hudEl) {
      hudEl.remove();
      hudEl = null;
    }
    debugActive = false;
    listeners.clear();
    initialized = false;
    if (defaultClient === client) {
      defaultClient = null;
    }
  };

  void initialized;

  const client: I18nClient = {
    init,
    getLocale: () => currentLocale,
    getLocaleMeta,
    setLocale,
    loadNamespaces,
    t,
    tHtml,
    formatNumber,
    formatDate,
    bindDom,
    bindSwitchers,
    subscribe,
    getDiagnostics,
    mountDebugHud,
    destroy,
  };
  return client;
}

let defaultClient: I18nClient | null = null;

export async function initI18n(
  options: CreateI18nOptions,
  root?: ParentNode,
): Promise<I18nClient> {
  const client = createI18n(options);
  defaultClient = client;
  await client.init(root);
  return client;
}

export function getDefaultI18n(): I18nClient | null {
  return defaultClient;
}

export function t(
  key: string,
  params?: Record<string, string | number | boolean | undefined>,
): string {
  if (defaultClient) return defaultClient.t(key, params);
  const raw = typeof params?.defaultValue === "string" ? params.defaultValue : key;
  return interpolate(raw, params, false);
}

export function tHtml(
  key: string,
  params?: Record<string, string | number | boolean | undefined>,
): string {
  if (defaultClient) return defaultClient.tHtml(key, params);
  const raw = typeof params?.defaultValue === "string" ? params.defaultValue : key;
  return sanitizeLocalizedHtml(interpolate(raw, params, true));
}
