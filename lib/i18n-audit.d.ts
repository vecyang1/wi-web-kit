export interface I18nAuditFinding {
    severity: "error" | "warning";
    rule: string;
    locale: string;
    namespace?: string;
    key?: string;
    file?: string;
    message: string;
}
export interface LocaleCoverageReport {
    bcp47: string;
    total_keys: number;
    missing: number;
    extra: number;
    placeholder_errors: number;
    html_errors: number;
    empty_values: number;
    untranslated_suspects: number;
    coverage_pct: number;
}
export interface I18nManifest {
    schema_version: 1;
    generated_at: string;
    base_locale: string;
    namespaces: string[];
    base_key_counts: Record<string, number>;
    locales: Record<string, LocaleCoverageReport>;
}
export interface AuditI18nOptions {
    localesDir: string;
    baseLocale?: string;
    locales?: readonly string[];
    namespaces?: readonly string[];
    cwd?: string;
    scanHtml?: readonly string[];
    scanJs?: readonly string[];
    scanPy?: readonly string[];
    banHardcodedCjk?: readonly string[];
    allowCjkPaths?: readonly string[];
    allowedHtmlTags?: readonly string[];
    allowIdentical?: readonly string[];
    writeManifest?: string;
    strict?: boolean;
    /** Compare inline HTML text/attributes and JS defaultValue literals with the base catalog (default true). */
    checkDefaults?: boolean;
}
export interface AuditI18nResult {
    status: "PASS" | "FAIL" | "INCONCLUSIVE";
    exitCode: 0 | 1 | 2;
    baseLocale: string;
    locales: string[];
    namespaces: string[];
    findings: I18nAuditFinding[];
    errorCount: number;
    warningCount: number;
    /** Inline defaults compared with the base catalog (denominator of the drift check). */
    defaultsGraded: number;
    manifest: I18nManifest | null;
}
export declare function auditI18n(options: AuditI18nOptions): AuditI18nResult;
