/**
 * wi-web-kit/request-logs
 *
 * Zero-runtime-dependency, Web-Standard-only request log kit for Cloudflare Pages / Workers,
 * Next.js Edge, and Node 18+:
 * - Hot path: `createRequestLoggerMiddleware` stamps `x-request-id`, times the handler, and schedules
 *   the write through `waitUntil` (zero synchronous storage waits; thrown errors are logged and rethrown).
 * - Hot store: `D1RequestLogStore` (duck-typed D1 / SQLite, single `db.batch()` per list) or
 *   `MemoryRequestLogStore` (preview/tests), both with cursor pagination, filters, tenant isolation, prune.
 * - Cold sink: `createHyperdxRequestLogSink` (OTLP HTTP `/v1/logs`, non-throwing, `redirect: "manual"`).
 * - Read surfaces: `createRequestLogsHandlers` (REST), `createRequestLogsMcpTools` (`list_logs` / `get_log`),
 *   `renderRequestLogsViewHtml` (vendor-neutral bilingual console).
 */
export type RequestLogSource = "console" | "api" | "mcp" | "webhook" | "cron" | "system";
export type StatusClass = "2xx" | "3xx" | "4xx" | "5xx";
export declare const REQUEST_LOG_SOURCES: readonly RequestLogSource[];
export declare const REQUEST_LOG_STATUS_CLASSES: readonly StatusClass[];
export interface RequestLogEntry {
    id: string;
    request_id: string;
    created_at: string;
    method: string;
    path: string;
    route: string | null;
    status: number;
    status_class: StatusClass;
    duration_ms: number;
    error_code: string | null;
    fix_hint: string | null;
    source: RequestLogSource;
    actor_type: string | null;
    actor_name: string | null;
    api_key_id: string | null;
    api_key_name: string | null;
    tenant_scope: string | null;
    mcp_tool: string | null;
    user_agent: string | null;
    detail: Record<string, unknown> | null;
}
export interface RequestLogQuery {
    limit?: number;
    cursor?: string | null;
    /** ISO timestamp, epoch ms, or relative window such as `15m`, `1h`, `24h`, `7d`. */
    since?: string | number | null;
    until?: string | number | null;
    status?: number | null;
    status_class?: StatusClass | null;
    method?: string | null;
    route?: string | null;
    error_code?: string | null;
    api_key_id?: string | null;
    source?: RequestLogSource | null;
    tenant_scope?: string | null;
    /**
     * When provided (array), only rows whose tenant is in this list are visible; unscoped rows
     * (`tenant_scope = null`) are hidden. `null`/`undefined` means unrestricted (platform operator).
     */
    allowed_tenants?: readonly string[] | null;
    /** Free-text search over id, request_id, path, route, error_code, mcp_tool. */
    q?: string | null;
}
export interface RequestLogCounts {
    total: number;
    "2xx": number;
    "3xx": number;
    "4xx": number;
    "5xx": number;
}
export interface RequestLogListResult {
    object: "list";
    data: RequestLogEntry[];
    has_more: boolean;
    next_cursor: string | null;
    counts: RequestLogCounts;
}
export interface RequestLogInsertResult {
    ok: boolean;
    skipped?: "missing_table" | "duplicate";
    error?: string;
}
export interface RequestLogPruneOptions {
    retentionDays?: number;
    maxRows?: number;
    now?: number;
}
export interface RequestLogPruneResult {
    deleted_expired: number;
    deleted_overflow: number;
    remaining: number;
}
export interface RequestLogLookupOptions {
    allowed_tenants?: readonly string[] | null;
}
export interface RequestLogStore {
    insert(entry: RequestLogEntry): Promise<RequestLogInsertResult>;
    list(query?: RequestLogQuery): Promise<RequestLogListResult>;
    getByIdOrRequestId(idOrRequestId: string, options?: RequestLogLookupOptions): Promise<RequestLogEntry | null>;
    prune(options?: RequestLogPruneOptions): Promise<RequestLogPruneResult>;
}
export declare class RequestLogQueryError extends Error {
    readonly code = "invalid_query";
    readonly field: string;
    constructor(field: string, message: string);
}
export declare const REQUEST_LOG_SENSITIVE_KEY_RE: RegExp;
export declare const REQUEST_LOG_DETAIL_MAX_BYTES = 2048;
export declare const REQUEST_LOG_USER_AGENT_MAX = 160;
/** Scrubs emails, bearer tokens, API keys (`shk_live_…`, `as_…`, `sk-…`), JWTs, and binary blobs from a string. */
export declare function scrubRequestLogString(raw: string, maxLength?: number): string;
/**
 * Deep-sanitizes any JSON-like value for request log storage: sensitive keys become `"[redacted]"`,
 * strings are scrubbed, binary values are dropped, depth/array/key counts are capped.
 */
export declare function sanitizeRequestLogValue(value: unknown, depth?: number): unknown;
/** Sanitizes a detail object and caps its JSON form at ~2 KB (returns a truncated preview object when larger). */
export declare function sanitizeRequestLogDetail(detail: unknown, maxBytes?: number): Record<string, unknown> | null;
export declare function sanitizeUserAgent(raw: string | null | undefined): string | null;
export declare function classifyStatusClass(status: number): StatusClass;
export declare function normalizeErrorCode(raw: unknown): string | null;
export declare const DEFAULT_REQUEST_LOG_FIX_HINTS: Readonly<Record<string, string>>;
export declare const DEFAULT_REQUEST_LOG_FIX_HINTS_ZH: Readonly<Record<string, string>>;
export interface ResolveFixHintOptions {
    locale?: "en" | "zh";
    overrides?: Readonly<Record<string, string>> | null;
}
export declare function resolveDefaultFixHint(errorCode: string | null | undefined, options?: ResolveFixHintOptions): string | null;
export declare function isSafeRequestId(value: unknown): value is string;
export declare function generateRequestLogId(): string;
export declare function encodeRequestLogCursor(createdAt: string, id: string): string;
export declare function decodeRequestLogCursor(cursor: string): {
    created_at: string;
    id: string;
};
/** Converts ISO / epoch-ms / relative (`15m`, `24h`, `7d`) bounds into ISO strings. */
export declare function parseRequestLogTimeBound(value: string | number | null | undefined, field: string, now?: number): string | null;
export interface NormalizedRequestLogQuery {
    limit: number;
    cursor: {
        created_at: string;
        id: string;
    } | null;
    since: string | null;
    until: string | null;
    status: number | null;
    status_class: StatusClass | null;
    method: string | null;
    route: string | null;
    error_code: string | null;
    api_key_id: string | null;
    source: RequestLogSource | null;
    tenant_scope: string | null;
    allowed_tenants: string[] | null;
    q: string | null;
}
/** Validates and normalizes a query (throws `RequestLogQueryError` on malformed input). */
export declare function normalizeRequestLogQuery(query?: RequestLogQuery, now?: number): NormalizedRequestLogQuery;
export interface MemoryRequestLogStoreOptions {
    maxEntries?: number;
    now?: () => number;
}
/** In-memory store with the same semantics as `D1RequestLogStore` (preview, tests, single instance dev). */
export declare class MemoryRequestLogStore implements RequestLogStore {
    private entries;
    private readonly maxEntries;
    private readonly now;
    constructor(options?: MemoryRequestLogStoreOptions);
    get size(): number;
    snapshot(): RequestLogEntry[];
    insert(entry: RequestLogEntry): Promise<RequestLogInsertResult>;
    list(query?: RequestLogQuery): Promise<RequestLogListResult>;
    getByIdOrRequestId(idOrRequestId: string, options?: RequestLogLookupOptions): Promise<RequestLogEntry | null>;
    prune(options?: RequestLogPruneOptions): Promise<RequestLogPruneResult>;
}
/** Duck-typed subset of Cloudflare D1 `D1PreparedStatement`. */
export interface D1PreparedStatementLike {
    bind(...values: unknown[]): D1PreparedStatementLike;
    run(): Promise<unknown>;
    all(): Promise<{
        results?: unknown[];
    }>;
    first?(): Promise<unknown>;
}
/** Duck-typed subset of Cloudflare D1 `D1Database`. */
export interface D1DatabaseLike {
    prepare(sql: string): D1PreparedStatementLike;
    batch(statements: D1PreparedStatementLike[]): Promise<Array<{
        results?: unknown[];
        meta?: {
            changes?: number;
        };
    }>>;
}
export interface RequestLogsD1DdlOptions {
    /** Tenant column name (default `tenant_scope`; e.g. `brand_slug` for brand-scoped apps). */
    tenantColumn?: string;
    tableName?: string;
}
/** Returns idempotent DDL statements (table + 5 indexes) for the request log table. */
export declare function getRequestLogsD1DdlStatements(options?: RequestLogsD1DdlOptions): string[];
/** Returns the DDL as one `;`-joined SQL string (default tenant column `tenant_scope`). */
export declare function getRequestLogsD1Ddl(options?: RequestLogsD1DdlOptions): string;
/** Default DDL (tenant column `tenant_scope`). */
export declare const REQUEST_LOGS_D1_DDL: string;
export interface D1RequestLogStoreOptions extends RequestLogsD1DdlOptions {
    now?: () => number;
    onError?: (error: unknown, phase: "insert" | "list" | "get" | "prune" | "schema") => void;
}
/** D1 / SQLite-backed store (strictly parameterized SQL; single `db.batch()` per list call). */
export declare class D1RequestLogStore implements RequestLogStore {
    private readonly db;
    private readonly table;
    private readonly tenant;
    private readonly now;
    private readonly onError;
    private readonly selectColumns;
    constructor(db: D1DatabaseLike, options?: D1RequestLogStoreOptions);
    get tenantColumn(): string;
    /** Applies the idempotent DDL through one `db.batch()` call. */
    ensureSchema(): Promise<void>;
    insert(entry: RequestLogEntry): Promise<RequestLogInsertResult>;
    private buildWhere;
    list(query?: RequestLogQuery): Promise<RequestLogListResult>;
    getByIdOrRequestId(idOrRequestId: string, options?: RequestLogLookupOptions): Promise<RequestLogEntry | null>;
    prune(options?: RequestLogPruneOptions): Promise<RequestLogPruneResult>;
}
export type RequestLogSink = (entry: RequestLogEntry) => Promise<unknown> | unknown;
export interface HyperdxRequestLogSinkOptions {
    endpoint?: string | null;
    ingestionKey?: string | null;
    serviceName: string;
    serviceVersion?: string;
    environment?: string;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    onError?: (error: unknown) => void;
}
export interface HyperdxRequestLogSinkResult {
    ok: boolean;
    status?: number;
    skipped?: "not_configured";
    error?: string;
}
/** Builds the OTLP JSON payload for one request log entry (exported for tests and custom transports). */
export declare function buildRequestLogOtlpPayload(entry: RequestLogEntry, resource: {
    serviceName: string;
    serviceVersion?: string;
    environment?: string;
}): Record<string, unknown>;
/** Non-throwing OTLP HTTP `/v1/logs` sink (cold, long-retention leg of the dual write). */
export declare function createHyperdxRequestLogSink(options: HyperdxRequestLogSinkOptions): (entry: RequestLogEntry) => Promise<HyperdxRequestLogSinkResult>;
export interface RequestLoggerContext {
    request: Request;
    next: () => Promise<Response>;
    waitUntil?: (promise: Promise<unknown>) => void;
    data?: Record<string, unknown>;
    env?: unknown;
}
export interface RequestLogActorInfo {
    actor_type?: string | null;
    actor_name?: string | null;
    api_key_id?: string | null;
    api_key_name?: string | null;
    tenant_scope?: string | null;
    mcp_tool?: string | null;
    detail?: Record<string, unknown> | null;
}
export interface RequestLogShouldLogInput {
    request: Request;
    url: URL;
    method: string;
    path: string;
    status: number;
    source: RequestLogSource;
}
export interface RequestLoggerMiddlewareOptions<C extends RequestLoggerContext = RequestLoggerContext> {
    /** Hot store or a per-request resolver (e.g. `(ctx) => new D1RequestLogStore(ctx.env.DB)`). */
    store?: RequestLogStore | ((context: C) => RequestLogStore | null | undefined) | null;
    /** Extra sinks (e.g. `createHyperdxRequestLogSink`), or a per-request resolver. */
    sinks?: RequestLogSink[] | ((context: C) => RequestLogSink[] | null | undefined) | null;
    /** Return `false` to skip logging a `< 400` response. `>= 400` responses are always logged. */
    shouldLog?: (input: RequestLogShouldLogInput) => boolean;
    resolveSource?: (context: C, url: URL) => RequestLogSource;
    resolveRoute?: (url: URL, context: C) => string | null;
    /** Read actor/key/tenant info after the handler ran (defaults read `context.data`). */
    resolveActor?: (context: C, response: Response | null) => RequestLogActorInfo | null | undefined;
    fixHints?: Readonly<Record<string, string>>;
    fixHintLocale?: "en" | "zh";
    requestIdHeader?: string;
    maxBodyBytes?: number;
    now?: () => number;
    generateId?: () => string;
    onError?: (error: unknown, phase: "write" | "sink" | "extract") => void;
}
/** Default route normaliser: replaces UUID, numeric, and long opaque path segments with `:id`. */
export declare function defaultRequestLogRoute(url: URL): string;
/** Default source detection by path prefix and auth headers. */
export declare function defaultRequestLogSource(request: Request, url: URL): RequestLogSource;
/**
 * Formats a concise, deduplicated caller label for request logs:
 * - Collapses duplicate colon forms (`"service:service"` -> `"service"`).
 * - Deduplicates `api_key_name` vs `actor_name` when they normalize identically
 *   (e.g. `"Ops bot"` + `"ops-bot"` -> `"Ops bot"`).
 * - Deduplicates `actor_type` vs `actor_name` (`"service"` + `"service"` -> `"service"`).
 */
export declare function formatRequestLogCaller(entry: Pick<RequestLogEntry, "api_key_name" | "actor_name" | "actor_type">): string | null;
/** Reads `context.data.requestLog`, `operator`, `apiKey`, `tenant`, `mcpTool` set by downstream handlers. */
export declare function defaultResolveRequestLogActor(context: RequestLoggerContext): RequestLogActorInfo;
export interface RequestLogExtractedError {
    error_code: string | null;
    fix: string | null;
    message: string | null;
    jsonrpc_error_code: number | null;
}
/** Extracts `error_code` / `fix` / JSON-RPC error from a JSON response body. */
export declare function extractRequestLogErrorInfo(payload: unknown): RequestLogExtractedError;
/**
 * Request logger middleware for Pages Functions style `onRequest` chains:
 * `export const onRequest = [createRequestLoggerMiddleware({...}), otherMiddleware]`.
 */
export declare function createRequestLoggerMiddleware<C extends RequestLoggerContext = RequestLoggerContext>(options?: RequestLoggerMiddlewareOptions<C>): (context: C) => Promise<Response>;
export interface RequestLogsHandlerContext {
    request: Request;
    env?: unknown;
    data?: Record<string, unknown>;
    params?: Record<string, string | string[]>;
}
export interface RequestLogsHandlersOptions<C extends RequestLogsHandlerContext = RequestLogsHandlerContext> {
    store: RequestLogStore | ((context: C) => RequestLogStore | null | undefined);
    /** `null`/`undefined` = unrestricted; array = visible tenants only (unscoped rows hidden). */
    resolveAllowedTenants?: (context: C) => readonly string[] | null | undefined;
    /** Base URL (or template with `{request_id}`) for an external trace explorer; omitted = no `trace_url`. */
    traceExplorerBaseUrl?: string | null | ((context: C) => string | null | undefined);
    /** Optional post-processor (e.g. drop fields for tenant-locked viewers). */
    transformEntry?: (entry: RequestLogEntry & {
        trace_url?: string | null;
    }, context: C) => Record<string, unknown>;
    maxLimit?: number;
}
export interface RequestLogsHandlers<C extends RequestLogsHandlerContext = RequestLogsHandlerContext> {
    handleList(context: C): Promise<Response>;
    handleGetById(context: C, id: string): Promise<Response>;
    buildTraceExplorerUrl(entry: Pick<RequestLogEntry, "request_id" | "created_at">, baseUrl: string): string;
}
/** Builds a trace explorer link: replaces `{request_id}` / `{from}` / `{to}` or appends a `request.id` search. */
export declare function buildRequestLogTraceUrl(entry: Pick<RequestLogEntry, "request_id" | "created_at">, baseUrl: string, windowMs?: number): string;
/** Converts URLSearchParams into a `RequestLogQuery` (accepts `status_class`, `request_id`→`q`, `window`→`since`). */
export declare function requestLogQueryFromSearchParams(params: URLSearchParams): RequestLogQuery;
export declare function createRequestLogsHandlers<C extends RequestLogsHandlerContext = RequestLogsHandlerContext>(options: RequestLogsHandlersOptions<C>): RequestLogsHandlers<C>;
export interface RequestLogsMcpToolDefinition {
    name: "list_logs" | "get_log";
    description: string;
    scope: "read";
    inputSchema: Record<string, unknown>;
}
export interface RequestLogsMcpCallContext {
    allowed_tenants?: readonly string[] | null;
    [key: string]: unknown;
}
export interface RequestLogsMcpToolsOptions<X extends RequestLogsMcpCallContext = RequestLogsMcpCallContext> {
    store: RequestLogStore | ((context: X) => RequestLogStore | null | undefined);
    resolveAllowedTenants?: (context: X) => readonly string[] | null | undefined;
    /** Optional per-entry transform (e.g. drop internal fields). */
    transformEntry?: (entry: RequestLogEntry, context: X) => Record<string, unknown>;
    maxLimit?: number;
}
export interface RequestLogsMcpTools<X extends RequestLogsMcpCallContext = RequestLogsMcpCallContext> {
    definitions: RequestLogsMcpToolDefinition[];
    executors: {
        list_logs: (args: Record<string, unknown>, context: X) => Promise<Record<string, unknown>>;
        get_log: (args: Record<string, unknown>, context: X) => Promise<Record<string, unknown>>;
    };
    call(name: string, args: Record<string, unknown>, context: X): Promise<Record<string, unknown>>;
}
export declare const REQUEST_LOGS_MCP_TOOL_DEFINITIONS: readonly RequestLogsMcpToolDefinition[];
export declare function createRequestLogsMcpTools<X extends RequestLogsMcpCallContext = RequestLogsMcpCallContext>(options: RequestLogsMcpToolsOptions<X>): RequestLogsMcpTools<X>;
export interface RenderRequestLogsViewHtmlOptions {
    apiBaseUrl?: string;
    title?: string;
    locale?: "zh" | "en";
    nonce?: string;
    /** Opt-in external trace explorer link when an entry carries an https `trace_url` (default `false`). */
    showExternalTraceLink?: boolean;
    /** @deprecated Use `showExternalTraceLink`. */
    showTraceLink?: boolean;
    /** Return a fragment (`<section>` + `<style>` + `<script>`) instead of a full document. */
    fragment?: boolean;
    pageSize?: number;
}
/** Framework-agnostic, zero-CDN, minimalist bilingual in-app request inspector (no vendor names). */
export declare function renderRequestLogsViewHtml(options?: RenderRequestLogsViewHtmlOptions): string;
