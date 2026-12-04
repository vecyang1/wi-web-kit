export declare const WI_I18N_VERSION = "0.7.0";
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
    setLocale(nextLocale: string, opts?: {
        source?: "user" | "popstate" | "api";
        syncUrl?: boolean;
        pushHistory?: boolean;
    }): Promise<string>;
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
export declare function normalizeLocale(raw: string | null | undefined, locales: readonly LocaleMeta[], defaultLocale: string): string;
export declare function resolveInitialLocale(opts: {
    urlSearch?: string;
    urlParam?: string | false;
    cookieValue?: string | null;
    storageValue?: string | null;
    navigatorLanguages?: readonly string[];
    locales: readonly LocaleMeta[];
    defaultLocale: string;
}): {
    locale: string;
    source: "url" | "cookie" | "storage" | "navigator" | "default";
};
export declare function interpolate(template: string, params?: Record<string, unknown>, escapeValues?: boolean): string;
export declare function sanitizeLocalizedHtml(rawHtml: string, allowedTags?: readonly string[], docRef?: Document): string;
export declare function createI18n(options: CreateI18nOptions): I18nClient;
export declare function initI18n(options: CreateI18nOptions, root?: ParentNode): Promise<I18nClient>;
export declare function getDefaultI18n(): I18nClient | null;
export declare function t(key: string, params?: Record<string, string | number | boolean | undefined>): string;
export declare function tHtml(key: string, params?: Record<string, string | number | boolean | undefined>): string;
