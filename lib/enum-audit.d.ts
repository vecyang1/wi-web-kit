export type Expectation = "all" | readonly string[];
export interface EnumSource {
    /** ESM module (relative to cwd) and the exported array, e.g. functions/api/_lib/categories.js#CATEGORY_KEYS. */
    module?: string;
    export?: string;
    /** Or a JSON file and a dotted path to the array inside it. */
    json?: string;
    path?: string;
}
export type Surface = {
    kind: "html-select";
    files: string | readonly string[];
    name: string;
    expect?: Expectation;
} | {
    kind: "html-checkboxes";
    files: string | readonly string[];
    name: string;
    expect?: Expectation;
} | {
    kind: "html-attr";
    files: string | readonly string[];
    attr: string;
    expect?: Expectation;
} | {
    kind: "js-array";
    file: string;
    variable: string;
    expect?: Expectation;
} | {
    kind: "js-object-keys";
    file: string;
    variable: string;
    expect?: Expectation;
} | {
    kind: "locale-keys";
    localesDir: string;
    namespace: string;
    keys: readonly string[];
    locales?: readonly string[];
    expect?: Expectation;
};
export interface EnumSpec {
    name: string;
    source: EnumSource;
    /** Named subsets usable in expectations as "@name" (each is its own source). */
    subsets?: Record<string, EnumSource>;
    surfaces: readonly Surface[];
}
export interface BannedCopyRule {
    id: string;
    regex: string;
    flags?: string;
    /** Why this text is banned and what to do instead (printed with each hit). */
    reason?: string;
}
export interface EnumAuditConfig {
    enums?: readonly EnumSpec[];
    bannedCopy?: {
        files: string | readonly string[];
        exclude?: string | readonly string[];
        rules: readonly BannedCopyRule[];
    };
}
export interface SurfaceResult {
    enum: string;
    kind: Surface["kind"];
    where: string;
    expected: string[];
    actual: string[] | null;
    missing: string[];
    extra: string[];
    orderOk: boolean;
    status: "PASS" | "FAIL";
}
export interface BannedHit {
    rule: string;
    file: string;
    line: number;
    match: string;
    reason?: string;
}
export interface EnumAuditResult {
    status: "PASS" | "FAIL" | "INCONCLUSIVE";
    exitCode: 0 | 1 | 2;
    subjectsGraded: number;
    surfaces: SurfaceResult[];
    bannedFilesScanned: number;
    bannedHits: BannedHit[];
    inconclusive: string[];
}
export declare function auditEnums(config: EnumAuditConfig, opts?: {
    cwd?: string;
}): Promise<EnumAuditResult>;
export declare function formatEnumAudit(r: EnumAuditResult): string;
