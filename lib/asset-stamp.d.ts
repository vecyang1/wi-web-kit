export interface DerivedConstant {
    /** Identifier assigned with a string literal, e.g. LOCALE_ASSET_VERSION. */
    name: string;
    /** Glob (relative to cwd) of the files whose combined content defines the value. */
    glob: string;
    /** File (relative to cwd) that contains `NAME = "<value>"`. */
    file: string;
}
export interface AssetStampOptions {
    /** Web root that maps `/x` to `<root>/x`. */
    root: string;
    cwd?: string;
    /** URL prefixes served immutable. Defaults to prefixes read from `<root>/_headers`, else ["/assets/"]. */
    immutablePrefixes?: readonly string[];
    /** Text file extensions scanned for references. */
    scanExtensions?: readonly string[];
    derivedConstants?: readonly DerivedConstant[];
    /** Hex characters kept from the SHA-256 digest. */
    hashLength?: number;
    /** Write changes to disk (stamp) or only report them (check). */
    write?: boolean;
}
export interface AssetStampChange {
    file: string;
    kind: "reference" | "unversioned" | "constant";
    target: string;
    from: string | null;
    to: string;
}
export interface AssetStampResult {
    status: "PASS" | "FAIL" | "STAMPED" | "INCONCLUSIVE";
    exitCode: 0 | 1 | 2;
    immutablePrefixes: string[];
    filesScanned: number;
    referencesGraded: number;
    constantsGraded: number;
    passes: number;
    changes: AssetStampChange[];
    missingTargets: Array<{
        file: string;
        target: string;
    }>;
    message?: string;
}
/** Read `<root>/_headers` and return the path prefixes whose block sets `immutable`. */
export declare function readImmutablePrefixes(root: string): string[];
export declare function stampAssets(options: AssetStampOptions): AssetStampResult;
