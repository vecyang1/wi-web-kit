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
export declare function paramEnum<V extends string>(allowed: readonly V[], fallback: V): ParamCodec<V>;
export declare function paramString(fallback?: string, options?: {
    maxLength?: number;
    pattern?: RegExp;
    omitWhenDefault?: boolean;
}): ParamCodec<string>;
export declare function paramNumber(fallback: number, options?: {
    min?: number;
    max?: number;
    decimals?: number;
}): ParamCodec<number>;
export declare function paramBoolean(fallback: boolean): ParamCodec<boolean>;
export declare function paramStringList(fallback?: readonly string[], options?: {
    allowed?: readonly string[];
    maxItems?: number;
}): ParamCodec<string[]>;
export declare function createSchemaUrlCodec<T extends object>(schema: {
    [K in keyof T & string]: ParamCodec<T[K]>;
}): UrlStateCodec<T>;
export declare function writeSearchParams(nextSearch: string, options?: {
    mode?: HistoryWriteMode;
    statePatch?: Record<string, unknown>;
    win?: Window;
}): boolean;
export declare function subscribePopState<T>(parseSearch: (search: string) => T, onChange: (state: T) => void, win?: Window | undefined): () => void;
export declare function createUrlStateSync<T>(codec: UrlStateCodec<T>, options?: UrlStateSyncOptions): UrlStateSync<T>;
