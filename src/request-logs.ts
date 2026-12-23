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

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type RequestLogSource = "console" | "api" | "mcp" | "webhook" | "cron" | "system";
export type StatusClass = "2xx" | "3xx" | "4xx" | "5xx";

export const REQUEST_LOG_SOURCES: readonly RequestLogSource[] = Object.freeze([
  "console",
  "api",
  "mcp",
  "webhook",
  "cron",
  "system",
]);
export const REQUEST_LOG_STATUS_CLASSES: readonly StatusClass[] = Object.freeze([
  "2xx",
  "3xx",
  "4xx",
  "5xx",
]);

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
  getByIdOrRequestId(
    idOrRequestId: string,
    options?: RequestLogLookupOptions,
  ): Promise<RequestLogEntry | null>;
  prune(options?: RequestLogPruneOptions): Promise<RequestLogPruneResult>;
}

export class RequestLogQueryError extends Error {
  readonly code = "invalid_query";
  readonly field: string;
  constructor(field: string, message: string) {
    super(message);
    this.name = "RequestLogQueryError";
    this.field = field;
  }
}

// ---------------------------------------------------------------------------
// Sanitization
// ---------------------------------------------------------------------------

export const REQUEST_LOG_SENSITIVE_KEY_RE =
  /(token|secret|password|passwd|authorization|cookie|api[_-]?key|credential|bearer|signature|private[_-]?key)/i;

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bshk_(?:live|test)_[A-Za-z0-9_-]{4,}/g,
  /\bas_[A-Za-z0-9_-]{12,}/g,
  /\bsk-(?:proj-|ant-|or-)?[A-Za-z0-9_-]{12,}/g,
  /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g,
  /\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{16,}/g,
  /\b(?:xox[abprs])-[A-Za-z0-9-]{10,}/g,
];
const BINARY_PREFIX_RE = /^(data:|blob:)/i;
const LONG_BASE64_RE = /[A-Za-z0-9+/_-]{120,}={0,2}/g;

export const REQUEST_LOG_DETAIL_MAX_BYTES = 2048;
export const REQUEST_LOG_USER_AGENT_MAX = 160;
const MAX_STRING = 512;
const MAX_DEPTH = 4;
const MAX_ARRAY = 20;
const MAX_KEYS = 40;

/** Scrubs emails, bearer tokens, API keys (`shk_live_…`, `as_…`, `sk-…`), JWTs, and binary blobs from a string. */
export function scrubRequestLogString(raw: string, maxLength = MAX_STRING): string {
  let text = String(raw);
  if (BINARY_PREFIX_RE.test(text.trim())) return "[binary]";
  text = text.replace(BEARER_RE, "Bearer [redacted]");
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, "[redacted]");
  }
  text = text.replace(EMAIL_RE, "[email]");
  text = text.replace(LONG_BASE64_RE, "[binary]");
  if (text.length > maxLength) text = `${text.slice(0, Math.max(0, maxLength - 1))}…`;
  return text;
}

/**
 * Deep-sanitizes any JSON-like value for request log storage: sensitive keys become `"[redacted]"`,
 * strings are scrubbed, binary values are dropped, depth/array/key counts are capped.
 */
export function sanitizeRequestLogValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return scrubRequestLogString(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function" || typeof value === "symbol") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (
    (typeof ArrayBuffer !== "undefined" && (value instanceof ArrayBuffer || ArrayBuffer.isView(value))) ||
    (typeof Blob !== "undefined" && value instanceof Blob)
  ) {
    return "[binary]";
  }
  if (depth >= MAX_DEPTH) return "[truncated]";
  if (Array.isArray(value)) {
    const out = value.slice(0, MAX_ARRAY).map((item) => sanitizeRequestLogValue(item, depth + 1));
    if (value.length > MAX_ARRAY) out.push(`[+${value.length - MAX_ARRAY} more]`);
    return out;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      if (count >= MAX_KEYS) {
        out._truncated_keys = true;
        break;
      }
      const safeKey = key.slice(0, 64);
      out[safeKey] = REQUEST_LOG_SENSITIVE_KEY_RE.test(key)
        ? "[redacted]"
        : sanitizeRequestLogValue(inner, depth + 1);
      count += 1;
    }
    return out;
  }
  return null;
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/** Sanitizes a detail object and caps its JSON form at ~2 KB (returns a truncated preview object when larger). */
export function sanitizeRequestLogDetail(
  detail: unknown,
  maxBytes = REQUEST_LOG_DETAIL_MAX_BYTES,
): Record<string, unknown> | null {
  if (detail === null || detail === undefined) return null;
  const sanitized = sanitizeRequestLogValue(detail);
  const objectValue: Record<string, unknown> =
    sanitized && typeof sanitized === "object" && !Array.isArray(sanitized)
      ? (sanitized as Record<string, unknown>)
      : { value: sanitized };
  if (Object.keys(objectValue).length === 0) return null;
  const json = JSON.stringify(objectValue);
  const bytes = utf8Length(json);
  if (bytes <= maxBytes) return objectValue;
  return {
    _truncated: true,
    _bytes: bytes,
    preview: json.slice(0, Math.max(64, Math.floor(maxBytes / 2) - 64)),
  };
}

export function sanitizeUserAgent(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const text = scrubRequestLogString(raw.replace(/[\r\n\t]+/g, " ").trim(), REQUEST_LOG_USER_AGENT_MAX);
  return text ? text.slice(0, REQUEST_LOG_USER_AGENT_MAX) : null;
}

export function classifyStatusClass(status: number): StatusClass {
  if (!Number.isFinite(status)) return "5xx";
  if (status >= 500) return "5xx";
  if (status >= 400) return "4xx";
  if (status >= 300) return "3xx";
  if (status >= 100) return "2xx";
  return "5xx";
}

const ERROR_CODE_RE = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/;

export function normalizeErrorCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!ERROR_CODE_RE.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

// ---------------------------------------------------------------------------
// Fix hints
// ---------------------------------------------------------------------------

export const DEFAULT_REQUEST_LOG_FIX_HINTS: Readonly<Record<string, string>> = Object.freeze({
  missing_api_key:
    "Send the key in the Authorization header as `Bearer <key>` (or `x-api-key`). Create one under Settings → API keys.",
  invalid_api_key:
    "The key was not recognised. Copy it again from Settings → API keys and check for truncation or extra whitespace.",
  api_key_revoked:
    "This key was revoked. Create a new key under Settings → API keys and rotate it in the calling system.",
  insufficient_api_key_scope:
    "The key lacks the scope this endpoint requires. Edit the key scopes (read / write / admin) or use a key with the right scope.",
  tenant_scope_forbidden:
    "The key or operator is limited to other tenants. Use a key scoped to this tenant or ask an admin to widen its scope.",
  viewer_read_only:
    "Viewer role is read-only. Ask a workspace admin to grant an operator or admin role for write actions.",
  invalid_hmac_signature:
    "Webhook signature did not match. Confirm the shared signing secret on both sides and sign the raw, unmodified body.",
  rate_limit_exceeded:
    "Too many requests. Back off and retry after the `Retry-After` interval, or batch calls.",
  not_found:
    "The route or record does not exist or is not visible to this caller. Check the path, id, and tenant scope.",
  internal_server_error:
    "Unexpected server error. Retry once; if it persists, share this x-request-id with the platform team.",
  automation_owner_blocked:
    "Another automation owns this conversation. Pause the other automation or hand the conversation over before retrying.",
  conversation_conflict:
    "The conversation changed since it was loaded. Refresh to get the latest state and retry the action.",
});

export const DEFAULT_REQUEST_LOG_FIX_HINTS_ZH: Readonly<Record<string, string>> = Object.freeze({
  missing_api_key: "请求缺少密钥。在 Authorization 头中以 `Bearer <key>`（或 `x-api-key`）携带；在 设置 → API 密钥 创建。",
  invalid_api_key: "密钥无法识别。从 设置 → API 密钥 重新复制，检查是否被截断或含多余空格。",
  api_key_revoked: "该密钥已吊销。在 设置 → API 密钥 新建密钥，并在调用方完成轮换。",
  insufficient_api_key_scope: "密钥权限不足。调整密钥权限（read / write / admin）或换用具备相应权限的密钥。",
  tenant_scope_forbidden: "密钥或操作者仅限其他租户。改用本租户范围的密钥，或请管理员扩大范围。",
  viewer_read_only: "查看者角色只读。请工作区管理员授予操作员或管理员角色后再执行写操作。",
  invalid_hmac_signature: "Webhook 签名不匹配。确认双方共享签名密钥一致，并对原始未修改的请求体签名。",
  rate_limit_exceeded: "请求过于频繁。按 `Retry-After` 间隔退避重试，或合并批量调用。",
  not_found: "路由或记录不存在，或对当前调用方不可见。检查路径、ID 与租户范围。",
  internal_server_error: "服务端意外错误。可重试一次；若持续出现，把此 x-request-id 提供给平台团队。",
  automation_owner_blocked: "该会话由其他自动化接管。先暂停该自动化或移交会话后再重试。",
  conversation_conflict: "会话已被更新。刷新获取最新状态后重试。",
});

export interface ResolveFixHintOptions {
  locale?: "en" | "zh";
  overrides?: Readonly<Record<string, string>> | null;
}

export function resolveDefaultFixHint(
  errorCode: string | null | undefined,
  options: ResolveFixHintOptions = {},
): string | null {
  const code = normalizeErrorCode(errorCode ?? "");
  if (!code) return null;
  const override = options.overrides?.[code];
  if (typeof override === "string" && override.trim()) return override.trim();
  const table = options.locale === "zh" ? DEFAULT_REQUEST_LOG_FIX_HINTS_ZH : DEFAULT_REQUEST_LOG_FIX_HINTS;
  return table[code] ?? null;
}

function defaultErrorCodeForStatus(status: number): string | null {
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limit_exceeded";
  if (status >= 500) return "internal_server_error";
  return null;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

const REQUEST_ID_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const LOOKUP_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const TENANT_COLUMN_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const RELATIVE_WINDOW_RE = /^(\d{1,6})\s*(s|m|h|d|w)$/i;

export function isSafeRequestId(value: unknown): value is string {
  return typeof value === "string" && REQUEST_ID_RE.test(value);
}

export function generateRequestLogId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function base64UrlEncode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(text: string): string {
  const normalized = text.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function encodeRequestLogCursor(createdAt: string, id: string): string {
  return base64UrlEncode(`${createdAt}|${id}`);
}

export function decodeRequestLogCursor(cursor: string): { created_at: string; id: string } {
  let decoded: string;
  try {
    if (!/^[A-Za-z0-9_-]{4,400}$/.test(cursor)) throw new Error("shape");
    decoded = base64UrlDecode(cursor);
  } catch {
    throw new RequestLogQueryError("cursor", "cursor is not a valid pagination token");
  }
  const sep = decoded.lastIndexOf("|");
  const createdAt = sep > 0 ? decoded.slice(0, sep) : "";
  const id = sep > 0 ? decoded.slice(sep + 1) : "";
  if (!createdAt || !id || Number.isNaN(Date.parse(createdAt)) || !LOOKUP_ID_RE.test(id)) {
    throw new RequestLogQueryError("cursor", "cursor is not a valid pagination token");
  }
  return { created_at: createdAt, id };
}

/** Converts ISO / epoch-ms / relative (`15m`, `24h`, `7d`) bounds into ISO strings. */
export function parseRequestLogTimeBound(
  value: string | number | null | undefined,
  field: string,
  now = Date.now(),
): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new RequestLogQueryError(field, `${field} must be a finite epoch ms`);
    return new Date(value).toISOString();
  }
  const text = String(value).trim();
  if (!text) return null;
  const rel = RELATIVE_WINDOW_RE.exec(text);
  if (rel) {
    const amount = Number(rel[1]);
    const unit = rel[2]!.toLowerCase();
    const factor =
      unit === "s" ? 1000 : unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : unit === "d" ? 86_400_000 : 604_800_000;
    return new Date(now - amount * factor).toISOString();
  }
  if (/^\d{10,13}$/.test(text)) {
    const n = Number(text);
    return new Date(text.length === 10 ? n * 1000 : n).toISOString();
  }
  const parsed = Date.parse(text);
  if (Number.isNaN(parsed)) {
    throw new RequestLogQueryError(field, `${field} must be ISO-8601, epoch ms, or a window like 1h / 24h / 7d`);
  }
  return new Date(parsed).toISOString();
}

export interface NormalizedRequestLogQuery {
  limit: number;
  cursor: { created_at: string; id: string } | null;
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

function cleanText(value: unknown, max = 128): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  return text.slice(0, max);
}

/** Validates and normalizes a query (throws `RequestLogQueryError` on malformed input). */
export function normalizeRequestLogQuery(
  query: RequestLogQuery = {},
  now = Date.now(),
): NormalizedRequestLogQuery {
  const rawLimit = query.limit === undefined || query.limit === null ? DEFAULT_LIMIT : Number(query.limit);
  if (!Number.isFinite(rawLimit)) throw new RequestLogQueryError("limit", "limit must be a number");
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(rawLimit)));

  let status: number | null = null;
  if (query.status !== undefined && query.status !== null && String(query.status) !== "") {
    status = Number(query.status);
    if (!Number.isInteger(status) || status < 100 || status > 599) {
      throw new RequestLogQueryError("status", "status must be an HTTP status code (100-599)");
    }
  }

  let statusClass: StatusClass | null = null;
  if (query.status_class) {
    const sc = String(query.status_class).toLowerCase() as StatusClass;
    if (!REQUEST_LOG_STATUS_CLASSES.includes(sc)) {
      throw new RequestLogQueryError("status_class", "status_class must be one of 2xx, 3xx, 4xx, 5xx");
    }
    statusClass = sc;
  }

  let source: RequestLogSource | null = null;
  if (query.source) {
    const s = String(query.source).toLowerCase() as RequestLogSource;
    if (!REQUEST_LOG_SOURCES.includes(s)) {
      throw new RequestLogQueryError("source", `source must be one of ${REQUEST_LOG_SOURCES.join(", ")}`);
    }
    source = s;
  }

  let method: string | null = null;
  if (query.method) {
    method = String(query.method).trim().toUpperCase();
    if (!/^[A-Z]{3,10}$/.test(method)) throw new RequestLogQueryError("method", "method must be an HTTP verb");
  }

  const allowed =
    query.allowed_tenants === null || query.allowed_tenants === undefined
      ? null
      : Array.from(new Set(query.allowed_tenants.map((t) => String(t).trim()).filter(Boolean))).slice(0, 200);

  return {
    limit,
    cursor: query.cursor ? decodeRequestLogCursor(String(query.cursor)) : null,
    since: parseRequestLogTimeBound(query.since, "since", now),
    until: parseRequestLogTimeBound(query.until, "until", now),
    status,
    status_class: statusClass,
    method,
    route: cleanText(query.route, 256),
    error_code: query.error_code ? normalizeErrorCode(String(query.error_code)) ?? cleanText(query.error_code, 64) : null,
    api_key_id: cleanText(query.api_key_id),
    source,
    tenant_scope: cleanText(query.tenant_scope),
    allowed_tenants: allowed,
    q: cleanText(query.q),
  };
}

function emptyCounts(): RequestLogCounts {
  return { total: 0, "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0 };
}

function emptyList(): RequestLogListResult {
  return { object: "list", data: [], has_more: false, next_cursor: null, counts: emptyCounts() };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isMissingTableError(err: unknown): boolean {
  return /no such table/i.test(errorMessage(err));
}

// ---------------------------------------------------------------------------
// Memory store
// ---------------------------------------------------------------------------

function matchesQuery(entry: RequestLogEntry, q: NormalizedRequestLogQuery, includeCursor: boolean): boolean {
  if (q.allowed_tenants) {
    if (!entry.tenant_scope || !q.allowed_tenants.includes(entry.tenant_scope)) return false;
  }
  if (q.tenant_scope && entry.tenant_scope !== q.tenant_scope) return false;
  if (q.since && entry.created_at < q.since) return false;
  if (q.until && entry.created_at > q.until) return false;
  if (q.status !== null && entry.status !== q.status) return false;
  if (q.status_class && entry.status_class !== q.status_class) return false;
  if (q.method && entry.method !== q.method) return false;
  if (q.route && entry.route !== q.route) return false;
  if (q.error_code && entry.error_code !== q.error_code) return false;
  if (q.api_key_id && entry.api_key_id !== q.api_key_id) return false;
  if (q.source && entry.source !== q.source) return false;
  if (q.q) {
    const needle = q.q.toLowerCase();
    const haystack = [entry.id, entry.request_id, entry.path, entry.route, entry.error_code, entry.mcp_tool];
    if (!haystack.some((v) => typeof v === "string" && v.toLowerCase().includes(needle))) return false;
  }
  if (includeCursor && q.cursor) {
    const { created_at, id } = q.cursor;
    if (!(entry.created_at < created_at || (entry.created_at === created_at && entry.id < id))) return false;
  }
  return true;
}

function compareDesc(a: RequestLogEntry, b: RequestLogEntry): number {
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

export interface MemoryRequestLogStoreOptions {
  maxEntries?: number;
  now?: () => number;
}

/** In-memory store with the same semantics as `D1RequestLogStore` (preview, tests, single instance dev). */
export class MemoryRequestLogStore implements RequestLogStore {
  private entries: RequestLogEntry[] = [];
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: MemoryRequestLogStoreOptions = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? 50_000);
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.entries.length;
  }

  snapshot(): RequestLogEntry[] {
    return this.entries.map((e) => ({ ...e }));
  }

  async insert(entry: RequestLogEntry): Promise<RequestLogInsertResult> {
    if (this.entries.some((e) => e.id === entry.id)) return { ok: false, skipped: "duplicate" };
    this.entries.push({ ...entry, detail: entry.detail ? { ...entry.detail } : null });
    if (this.entries.length > this.maxEntries) {
      this.entries.sort(compareDesc);
      this.entries.length = this.maxEntries;
    }
    return { ok: true };
  }

  async list(query: RequestLogQuery = {}): Promise<RequestLogListResult> {
    const q = normalizeRequestLogQuery(query, this.now());
    const counts = emptyCounts();
    const matching: RequestLogEntry[] = [];
    for (const entry of this.entries) {
      if (!matchesQuery(entry, q, false)) continue;
      counts.total += 1;
      counts[entry.status_class] += 1;
      if (matchesQuery(entry, q, true)) matching.push(entry);
    }
    matching.sort(compareDesc);
    const page = matching.slice(0, q.limit).map((e) => ({ ...e }));
    const hasMore = matching.length > q.limit;
    const last = page[page.length - 1];
    return {
      object: "list",
      data: page,
      has_more: hasMore,
      next_cursor: hasMore && last ? encodeRequestLogCursor(last.created_at, last.id) : null,
      counts,
    };
  }

  async getByIdOrRequestId(
    idOrRequestId: string,
    options: RequestLogLookupOptions = {},
  ): Promise<RequestLogEntry | null> {
    const key = String(idOrRequestId ?? "").trim();
    if (!LOOKUP_ID_RE.test(key)) return null;
    const allowed = options.allowed_tenants ?? null;
    const found = this.entries
      .filter((e) => e.id === key || e.request_id === key)
      .filter((e) => !allowed || (e.tenant_scope !== null && allowed.includes(e.tenant_scope)))
      .sort(compareDesc)[0];
    return found ? { ...found } : null;
  }

  async prune(options: RequestLogPruneOptions = {}): Promise<RequestLogPruneResult> {
    const retentionDays = options.retentionDays ?? 14;
    const maxRows = Math.max(0, Math.floor(options.maxRows ?? 50_000));
    const cutoff = new Date((options.now ?? this.now()) - retentionDays * 86_400_000).toISOString();
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.created_at >= cutoff);
    const deletedExpired = before - this.entries.length;
    let deletedOverflow = 0;
    if (this.entries.length > maxRows) {
      this.entries.sort(compareDesc);
      deletedOverflow = this.entries.length - maxRows;
      this.entries.length = maxRows;
    }
    return { deleted_expired: deletedExpired, deleted_overflow: deletedOverflow, remaining: this.entries.length };
  }
}

// ---------------------------------------------------------------------------
// D1 store
// ---------------------------------------------------------------------------

/** Duck-typed subset of Cloudflare D1 `D1PreparedStatement`. */
export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  run(): Promise<unknown>;
  all(): Promise<{ results?: unknown[] }>;
  first?(): Promise<unknown>;
}

/** Duck-typed subset of Cloudflare D1 `D1Database`. */
export interface D1DatabaseLike {
  prepare(sql: string): D1PreparedStatementLike;
  batch(statements: D1PreparedStatementLike[]): Promise<Array<{ results?: unknown[]; meta?: { changes?: number } }>>;
}

export interface RequestLogsD1DdlOptions {
  /** Tenant column name (default `tenant_scope`; e.g. `brand_slug` for brand-scoped apps). */
  tenantColumn?: string;
  tableName?: string;
}

const RESERVED_COLUMNS = new Set([
  "id",
  "request_id",
  "created_at",
  "method",
  "path",
  "route",
  "status",
  "status_class",
  "duration_ms",
  "error_code",
  "fix_hint",
  "source",
  "actor_type",
  "actor_name",
  "api_key_id",
  "api_key_name",
  "mcp_tool",
  "user_agent",
  "detail_json",
]);

function resolveIdentifiers(options: RequestLogsD1DdlOptions = {}): { table: string; tenant: string } {
  const tenant = (options.tenantColumn ?? "tenant_scope").trim();
  const table = (options.tableName ?? "api_request_logs").trim();
  if (!TENANT_COLUMN_RE.test(tenant) || RESERVED_COLUMNS.has(tenant.toLowerCase())) {
    throw new Error(`wi-web-kit/request-logs: invalid tenantColumn "${tenant}"`);
  }
  if (!TENANT_COLUMN_RE.test(table)) {
    throw new Error(`wi-web-kit/request-logs: invalid tableName "${table}"`);
  }
  return { table, tenant };
}

/** Returns idempotent DDL statements (table + 5 indexes) for the request log table. */
export function getRequestLogsD1DdlStatements(options: RequestLogsD1DdlOptions = {}): string[] {
  const { table, tenant } = resolveIdentifiers(options);
  const idx = table === "api_request_logs" ? "idx_api_request_logs" : `idx_${table}`;
  return [
    `CREATE TABLE IF NOT EXISTS ${table} (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  route TEXT,
  status INTEGER NOT NULL,
  status_class TEXT NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  fix_hint TEXT,
  source TEXT NOT NULL DEFAULT 'api',
  actor_type TEXT,
  actor_name TEXT,
  api_key_id TEXT,
  api_key_name TEXT,
  ${tenant} TEXT,
  mcp_tool TEXT,
  user_agent TEXT,
  detail_json TEXT
)`,
    `CREATE INDEX IF NOT EXISTS ${idx}_created ON ${table} (created_at DESC, id DESC)`,
    `CREATE INDEX IF NOT EXISTS ${idx}_req_id ON ${table} (request_id)`,
    `CREATE INDEX IF NOT EXISTS ${idx}_tenant_created ON ${table} (${tenant}, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS ${idx}_key_created ON ${table} (api_key_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS ${idx}_status_created ON ${table} (status_class, created_at DESC)`,
  ];
}

/** Returns the DDL as one `;`-joined SQL string (default tenant column `tenant_scope`). */
export function getRequestLogsD1Ddl(options: RequestLogsD1DdlOptions = {}): string {
  return `${getRequestLogsD1DdlStatements(options).join(";\n")};`;
}

/** Default DDL (tenant column `tenant_scope`). */
export const REQUEST_LOGS_D1_DDL: string = getRequestLogsD1Ddl();

export interface D1RequestLogStoreOptions extends RequestLogsD1DdlOptions {
  now?: () => number;
  onError?: (error: unknown, phase: "insert" | "list" | "get" | "prune" | "schema") => void;
}

interface SqlFragment {
  where: string;
  params: unknown[];
}

/** D1 / SQLite-backed store (strictly parameterized SQL; single `db.batch()` per list call). */
export class D1RequestLogStore implements RequestLogStore {
  private readonly db: D1DatabaseLike;
  private readonly table: string;
  private readonly tenant: string;
  private readonly now: () => number;
  private readonly onError: D1RequestLogStoreOptions["onError"];
  private readonly selectColumns: string;

  constructor(db: D1DatabaseLike, options: D1RequestLogStoreOptions = {}) {
    const ids = resolveIdentifiers(options);
    this.db = db;
    this.table = ids.table;
    this.tenant = ids.tenant;
    this.now = options.now ?? Date.now;
    this.onError = options.onError;
    this.selectColumns = [
      "id",
      "request_id",
      "created_at",
      "method",
      "path",
      "route",
      "status",
      "status_class",
      "duration_ms",
      "error_code",
      "fix_hint",
      "source",
      "actor_type",
      "actor_name",
      "api_key_id",
      "api_key_name",
      `${this.tenant} AS tenant_scope`,
      "mcp_tool",
      "user_agent",
      "detail_json",
    ].join(", ");
  }

  get tenantColumn(): string {
    return this.tenant;
  }

  /** Applies the idempotent DDL through one `db.batch()` call. */
  async ensureSchema(): Promise<void> {
    const statements = getRequestLogsD1DdlStatements({ tenantColumn: this.tenant, tableName: this.table });
    await this.db.batch(statements.map((sql) => this.db.prepare(sql)));
  }

  async insert(entry: RequestLogEntry): Promise<RequestLogInsertResult> {
    try {
      const sql = `INSERT OR IGNORE INTO ${this.table} (id, request_id, created_at, method, path, route, status, status_class, duration_ms, error_code, fix_hint, source, actor_type, actor_name, api_key_id, api_key_name, ${this.tenant}, mcp_tool, user_agent, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
      await this.db
        .prepare(sql)
        .bind(
          entry.id,
          entry.request_id,
          entry.created_at,
          entry.method,
          entry.path,
          entry.route ?? null,
          Math.trunc(entry.status),
          entry.status_class,
          Math.max(0, Math.round(entry.duration_ms)),
          entry.error_code ?? null,
          entry.fix_hint ?? null,
          entry.source,
          entry.actor_type ?? null,
          entry.actor_name ?? null,
          entry.api_key_id ?? null,
          entry.api_key_name ?? null,
          entry.tenant_scope ?? null,
          entry.mcp_tool ?? null,
          entry.user_agent ?? null,
          entry.detail ? JSON.stringify(entry.detail) : null,
        )
        .run();
      return { ok: true };
    } catch (err) {
      if (isMissingTableError(err)) return { ok: false, skipped: "missing_table" };
      this.onError?.(err, "insert");
      return { ok: false, error: errorMessage(err).slice(0, 200) };
    }
  }

  private buildWhere(q: NormalizedRequestLogQuery, includeCursor: boolean): SqlFragment {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (q.allowed_tenants) {
      if (q.allowed_tenants.length === 0) {
        clauses.push("1 = 0");
      } else {
        clauses.push(`${this.tenant} IN (${q.allowed_tenants.map(() => "?").join(", ")})`);
        params.push(...q.allowed_tenants);
      }
    }
    if (q.tenant_scope) {
      clauses.push(`${this.tenant} = ?`);
      params.push(q.tenant_scope);
    }
    if (q.since) {
      clauses.push("created_at >= ?");
      params.push(q.since);
    }
    if (q.until) {
      clauses.push("created_at <= ?");
      params.push(q.until);
    }
    if (q.status !== null) {
      clauses.push("status = ?");
      params.push(q.status);
    }
    if (q.status_class) {
      clauses.push("status_class = ?");
      params.push(q.status_class);
    }
    if (q.method) {
      clauses.push("method = ?");
      params.push(q.method);
    }
    if (q.route) {
      clauses.push("route = ?");
      params.push(q.route);
    }
    if (q.error_code) {
      clauses.push("error_code = ?");
      params.push(q.error_code);
    }
    if (q.api_key_id) {
      clauses.push("api_key_id = ?");
      params.push(q.api_key_id);
    }
    if (q.source) {
      clauses.push("source = ?");
      params.push(q.source);
    }
    if (q.q) {
      const like = `%${q.q.toLowerCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      const cols = ["id", "request_id", "path", "route", "error_code", "mcp_tool"];
      clauses.push(`(${cols.map((c) => `LOWER(COALESCE(${c}, '')) LIKE ? ESCAPE '\\'`).join(" OR ")})`);
      for (let i = 0; i < cols.length; i += 1) params.push(like);
    }
    if (includeCursor && q.cursor) {
      clauses.push("(created_at < ? OR (created_at = ? AND id < ?))");
      params.push(q.cursor.created_at, q.cursor.created_at, q.cursor.id);
    }
    return { where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", params };
  }

  async list(query: RequestLogQuery = {}): Promise<RequestLogListResult> {
    const q = normalizeRequestLogQuery(query, this.now());
    const rowsWhere = this.buildWhere(q, true);
    const countWhere = this.buildWhere(q, false);
    const rowsSql = `SELECT ${this.selectColumns} FROM ${this.table} ${rowsWhere.where} ORDER BY created_at DESC, id DESC LIMIT ?`;
    const countSql = `SELECT COUNT(*) AS total, SUM(CASE WHEN status_class = '2xx' THEN 1 ELSE 0 END) AS c2xx, SUM(CASE WHEN status_class = '3xx' THEN 1 ELSE 0 END) AS c3xx, SUM(CASE WHEN status_class = '4xx' THEN 1 ELSE 0 END) AS c4xx, SUM(CASE WHEN status_class = '5xx' THEN 1 ELSE 0 END) AS c5xx FROM ${this.table} ${countWhere.where}`;
    let batchResult: Array<{ results?: unknown[] }>;
    try {
      batchResult = await this.db.batch([
        this.db.prepare(rowsSql).bind(...rowsWhere.params, q.limit + 1),
        this.db.prepare(countSql).bind(...countWhere.params),
      ]);
    } catch (err) {
      if (isMissingTableError(err)) return emptyList();
      this.onError?.(err, "list");
      throw err;
    }
    const rows = (batchResult[0]?.results ?? []) as Record<string, unknown>[];
    const countRow = ((batchResult[1]?.results ?? [])[0] ?? {}) as Record<string, unknown>;
    const entries = rows.map(rowToEntry);
    const hasMore = entries.length > q.limit;
    const page = entries.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      object: "list",
      data: page,
      has_more: hasMore,
      next_cursor: hasMore && last ? encodeRequestLogCursor(last.created_at, last.id) : null,
      counts: {
        total: Number(countRow.total ?? 0) || 0,
        "2xx": Number(countRow.c2xx ?? 0) || 0,
        "3xx": Number(countRow.c3xx ?? 0) || 0,
        "4xx": Number(countRow.c4xx ?? 0) || 0,
        "5xx": Number(countRow.c5xx ?? 0) || 0,
      },
    };
  }

  async getByIdOrRequestId(
    idOrRequestId: string,
    options: RequestLogLookupOptions = {},
  ): Promise<RequestLogEntry | null> {
    const key = String(idOrRequestId ?? "").trim();
    if (!LOOKUP_ID_RE.test(key)) return null;
    const params: unknown[] = [key, key];
    let tenantClause = "";
    const allowed = options.allowed_tenants;
    if (allowed !== null && allowed !== undefined) {
      const list = allowed.map((t) => String(t).trim()).filter(Boolean);
      if (list.length === 0) return null;
      tenantClause = ` AND ${this.tenant} IN (${list.map(() => "?").join(", ")})`;
      params.push(...list);
    }
    try {
      const res = await this.db
        .prepare(
          `SELECT ${this.selectColumns} FROM ${this.table} WHERE (id = ? OR request_id = ?)${tenantClause} ORDER BY created_at DESC, id DESC LIMIT 1`,
        )
        .bind(...params)
        .all();
      const row = (res.results ?? [])[0] as Record<string, unknown> | undefined;
      return row ? rowToEntry(row) : null;
    } catch (err) {
      if (isMissingTableError(err)) return null;
      this.onError?.(err, "get");
      throw err;
    }
  }

  async prune(options: RequestLogPruneOptions = {}): Promise<RequestLogPruneResult> {
    const retentionDays = options.retentionDays ?? 14;
    const maxRows = Math.max(0, Math.floor(options.maxRows ?? 50_000));
    const cutoff = new Date((options.now ?? this.now()) - retentionDays * 86_400_000).toISOString();
    try {
      const results = await this.db.batch([
        this.db.prepare(`DELETE FROM ${this.table} WHERE created_at < ?`).bind(cutoff),
        this.db
          .prepare(
            `DELETE FROM ${this.table} WHERE id IN (SELECT id FROM ${this.table} ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?)`,
          )
          .bind(maxRows),
        this.db.prepare(`SELECT COUNT(*) AS remaining FROM ${this.table}`),
      ]);
      const remainingRow = ((results[2]?.results ?? [])[0] ?? {}) as Record<string, unknown>;
      return {
        deleted_expired: Number(results[0]?.meta?.changes ?? 0) || 0,
        deleted_overflow: Number(results[1]?.meta?.changes ?? 0) || 0,
        remaining: Number(remainingRow.remaining ?? 0) || 0,
      };
    } catch (err) {
      if (isMissingTableError(err)) return { deleted_expired: 0, deleted_overflow: 0, remaining: 0 };
      this.onError?.(err, "prune");
      throw err;
    }
  }
}

function asNullableString(value: unknown): string | null {
  return value === null || value === undefined || value === "" ? null : String(value);
}

function rowToEntry(row: Record<string, unknown>): RequestLogEntry {
  let detail: Record<string, unknown> | null = null;
  if (typeof row.detail_json === "string" && row.detail_json) {
    try {
      const parsed = JSON.parse(row.detail_json) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) detail = parsed as Record<string, unknown>;
    } catch {
      detail = null;
    }
  }
  const status = Number(row.status ?? 0) || 0;
  const sc = String(row.status_class ?? "") as StatusClass;
  const source = String(row.source ?? "api") as RequestLogSource;
  return {
    id: String(row.id ?? ""),
    request_id: String(row.request_id ?? ""),
    created_at: String(row.created_at ?? ""),
    method: String(row.method ?? ""),
    path: String(row.path ?? ""),
    route: asNullableString(row.route),
    status,
    status_class: REQUEST_LOG_STATUS_CLASSES.includes(sc) ? sc : classifyStatusClass(status),
    duration_ms: Number(row.duration_ms ?? 0) || 0,
    error_code: asNullableString(row.error_code),
    fix_hint: asNullableString(row.fix_hint),
    source: REQUEST_LOG_SOURCES.includes(source) ? source : "api",
    actor_type: asNullableString(row.actor_type),
    actor_name: asNullableString(row.actor_name),
    api_key_id: asNullableString(row.api_key_id),
    api_key_name: asNullableString(row.api_key_name),
    tenant_scope: asNullableString(row.tenant_scope),
    mcp_tool: asNullableString(row.mcp_tool),
    user_agent: asNullableString(row.user_agent),
    detail,
  };
}

// ---------------------------------------------------------------------------
// OTLP cold sink
// ---------------------------------------------------------------------------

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

type OtlpValue = { stringValue: string } | { intValue: number } | { doubleValue: number } | { boolValue: boolean };

function otlpAttr(key: string, value: unknown): { key: string; value: OtlpValue } | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return { key, value: Number.isInteger(value) ? { intValue: value } : { doubleValue: value } };
  }
  if (typeof value === "boolean") return { key, value: { boolValue: value } };
  return { key, value: { stringValue: String(value).slice(0, 512) } };
}

function normalizeOtlpLogsEndpoint(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  return /\/v1\/logs$/.test(trimmed) ? trimmed : `${trimmed}/v1/logs`;
}

/** Builds the OTLP JSON payload for one request log entry (exported for tests and custom transports). */
export function buildRequestLogOtlpPayload(
  entry: RequestLogEntry,
  resource: { serviceName: string; serviceVersion?: string; environment?: string },
): Record<string, unknown> {
  const serviceName = resource.serviceName.trim() || "web-app";
  const serviceVersion = (resource.serviceVersion ?? "0.0.0").trim() || "0.0.0";
  const created = Date.parse(entry.created_at);
  const nano = `${Number.isNaN(created) ? Date.now() : created}000000`;
  const severityNumber = entry.status >= 500 ? 17 : entry.status >= 400 ? 13 : 9;
  const severityText = entry.status >= 500 ? "ERROR" : entry.status >= 400 ? "WARN" : "INFO";
  const resourceAttrs = [
    otlpAttr("service.name", serviceName),
    otlpAttr("service.version", serviceVersion),
    otlpAttr("deployment.environment", resource.environment?.trim() || "production"),
  ].filter(Boolean);
  const attrs = [
    otlpAttr("log.type", "request"),
    otlpAttr("http.request.method", entry.method),
    otlpAttr("url.path", entry.path),
    otlpAttr("http.route", entry.route),
    otlpAttr("http.response.status_code", entry.status),
    otlpAttr("http.response.status_class", entry.status_class),
    otlpAttr("http.duration_ms", entry.duration_ms),
    otlpAttr("request.id", entry.request_id),
    otlpAttr("request_log.id", entry.id),
    otlpAttr("error.code", entry.error_code),
    otlpAttr("log.source", entry.source),
    otlpAttr("actor.type", entry.actor_type),
    otlpAttr("api_key.id", entry.api_key_id),
    otlpAttr("tenant.scope", entry.tenant_scope),
    otlpAttr("mcp.tool", entry.mcp_tool),
  ].filter(Boolean);
  return {
    resourceLogs: [
      {
        resource: { attributes: resourceAttrs },
        scopeLogs: [
          {
            scope: { name: `${serviceName}.request-logs`, version: serviceVersion },
            logRecords: [
              {
                timeUnixNano: nano,
                observedTimeUnixNano: `${Date.now()}000000`,
                severityNumber,
                severityText,
                body: { stringValue: `${entry.method} ${entry.route ?? entry.path} ${entry.status}` },
                attributes: attrs,
              },
            ],
          },
        ],
      },
    ],
  };
}

/** Non-throwing OTLP HTTP `/v1/logs` sink (cold, long-retention leg of the dual write). */
export function createHyperdxRequestLogSink(
  options: HyperdxRequestLogSinkOptions,
): (entry: RequestLogEntry) => Promise<HyperdxRequestLogSinkResult> {
  const key = options.ingestionKey?.trim() ?? "";
  const endpointRaw = options.endpoint?.trim() ?? "";
  const timeoutMs = Math.max(100, options.timeoutMs ?? 2500);
  const serviceName = options.serviceName.trim() || "web-app";
  const serviceVersion = options.serviceVersion?.trim() || "0.0.0";
  return async (entry: RequestLogEntry): Promise<HyperdxRequestLogSinkResult> => {
    if (!key || !endpointRaw) return { ok: false, skipped: "not_configured" };
    const f = options.fetchImpl ?? fetch;
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const body = JSON.stringify(
        buildRequestLogOtlpPayload(entry, {
          serviceName,
          serviceVersion,
          environment: options.environment,
        }),
      );
      const res = await f(normalizeOtlpLogsEndpoint(endpointRaw), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: key,
          "User-Agent": `${serviceName}/${serviceVersion}`,
        },
        body,
        redirect: "manual",
        signal: controller?.signal,
      });
      return { ok: res.status >= 200 && res.status < 300, status: res.status };
    } catch (err) {
      options.onError?.(err);
      return { ok: false, error: errorMessage(err).slice(0, 200) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}

// ---------------------------------------------------------------------------
// Middleware (hot path)
// ---------------------------------------------------------------------------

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

const UUID_SEGMENT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Default route normaliser: replaces UUID, numeric, and long opaque path segments with `:id`. */
export function defaultRequestLogRoute(url: URL): string {
  const segments = url.pathname.split("/").map((seg) => {
    if (!seg) return seg;
    if (UUID_SEGMENT_RE.test(seg) || /^\d+$/.test(seg)) return ":id";
    if (seg.length >= 16 && /^[A-Za-z0-9_-]+$/.test(seg) && /\d/.test(seg)) return ":id";
    if (seg.includes("@")) return ":id";
    return seg;
  });
  return segments.join("/").slice(0, 256) || "/";
}

/** Default source detection by path prefix and auth headers. */
export function defaultRequestLogSource(request: Request, url: URL): RequestLogSource {
  const p = url.pathname.toLowerCase();
  if (/\/mcp(\/|$)/.test(p)) return "mcp";
  if (/\/webhooks?(\/|$)/.test(p)) return "webhook";
  if (/\/(cron|ops|jobs)(\/|$)/.test(p)) return "cron";
  const auth = request.headers.get("authorization") ?? "";
  if (/^bearer\s+/i.test(auth) || request.headers.has("x-api-key")) return "api";
  return "console";
}

function pickString(obj: Record<string, unknown> | null | undefined, keys: string[], max = 128): string | null {
  if (!obj) return null;
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === "string" && v.trim()) return scrubRequestLogString(v.trim(), max);
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function normalizeCallerToken(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
}

function collapseDuplicateColon(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const colon = trimmed.indexOf(":");
  if (colon > 0 && trimmed.indexOf(":", colon + 1) === -1) {
    const left = trimmed.slice(0, colon).trim();
    const right = trimmed.slice(colon + 1).trim();
    const leftNorm = normalizeCallerToken(left);
    if (leftNorm && leftNorm === normalizeCallerToken(right)) return left;
  }
  return trimmed;
}

/**
 * Formats a concise, deduplicated caller label for request logs:
 * - Collapses duplicate colon forms (`"service:service"` -> `"service"`).
 * - Deduplicates `api_key_name` vs `actor_name` when they normalize identically
 *   (e.g. `"Ops bot"` + `"ops-bot"` -> `"Ops bot"`).
 * - Deduplicates `actor_type` vs `actor_name` (`"service"` + `"service"` -> `"service"`).
 */
export function formatRequestLogCaller(
  entry: Pick<RequestLogEntry, "api_key_name" | "actor_name" | "actor_type">,
): string | null {
  const keyName = collapseDuplicateColon(entry.api_key_name ?? null);
  const actorName = collapseDuplicateColon(entry.actor_name ?? null);
  const actorType = collapseDuplicateColon(entry.actor_type ?? null);
  if (keyName && actorName) {
    const kn = normalizeCallerToken(keyName);
    const an = normalizeCallerToken(actorName);
    if (kn && kn === an) return keyName;
    return `${keyName} · ${actorName}`;
  }
  if (keyName) return keyName;
  if (actorName) return actorName;
  return actorType;
}

/** Reads `context.data.requestLog`, `operator`, `apiKey`, `tenant`, `mcpTool` set by downstream handlers. */
export function defaultResolveRequestLogActor(context: RequestLoggerContext): RequestLogActorInfo {
  const data = asRecord(context.data) ?? {};
  const explicit = asRecord(data.requestLog) ?? {};
  const operatorRaw = data.operator;
  const operator = asRecord(operatorRaw);
  const apiKey = asRecord(data.apiKey) ?? asRecord(operator?.apiKey) ?? asRecord(operator?.api_key);
  const actorType = collapseDuplicateColon(
    pickString(explicit, ["actor_type"]) ??
      pickString(operator, ["actor_type", "type", "kind", "role"], 32) ??
      (typeof operatorRaw === "string" ? "operator" : apiKey ? "api_key" : null),
  );
  const apiKeyName = collapseDuplicateColon(
    pickString(explicit, ["api_key_name"]) ??
      pickString(apiKey, ["name", "label"]) ??
      pickString(operator, ["api_key_name", "apiKeyName", "key_name", "keyName"]),
  );
  let actorName = collapseDuplicateColon(
    pickString(explicit, ["actor_name"]) ??
      pickString(operator, ["actor_name", "name", "label", "display_name", "displayName", "email", "id"]) ??
      (typeof operatorRaw === "string" ? scrubRequestLogString(operatorRaw, 128) : null),
  );
  if (actorName && apiKeyName) {
    const kn = normalizeCallerToken(apiKeyName);
    if (kn && kn === normalizeCallerToken(actorName)) actorName = null;
  }
  const info: RequestLogActorInfo = {
    actor_type: actorType,
    actor_name: actorName,
    api_key_id:
      pickString(explicit, ["api_key_id"]) ??
      pickString(apiKey, ["id", "key_id", "keyId"]) ??
      pickString(operator, ["api_key_id", "apiKeyId", "key_id", "keyId"]),
    api_key_name: apiKeyName,
    tenant_scope:
      pickString(explicit, ["tenant_scope"]) ??
      pickString(data, ["tenantScope", "tenant_scope", "tenant", "brandSlug", "brand_slug"]) ??
      pickString(operator, ["tenant_scope", "tenantScope", "tenant", "brand_slug", "brandSlug"]),
    mcp_tool: pickString(explicit, ["mcp_tool"]) ?? pickString(data, ["mcpTool", "mcp_tool"], 96),
    detail: asRecord(explicit.detail) ?? asRecord(data.requestLogDetail),
  };
  return info;
}

async function readCappedText(response: Response, maxBytes: number): Promise<string> {
  const body = response.body;
  if (!body) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      /* ignore */
    }
  }
  const merged = new Uint8Array(Math.min(total, maxBytes));
  let offset = 0;
  for (const chunk of chunks) {
    const slice = chunk.subarray(0, Math.max(0, merged.byteLength - offset));
    merged.set(slice, offset);
    offset += slice.byteLength;
    if (offset >= merged.byteLength) break;
  }
  return new TextDecoder().decode(merged);
}

export interface RequestLogExtractedError {
  error_code: string | null;
  fix: string | null;
  message: string | null;
  jsonrpc_error_code: number | null;
}

/** Extracts `error_code` / `fix` / JSON-RPC error from a JSON response body. */
export function extractRequestLogErrorInfo(payload: unknown): RequestLogExtractedError {
  const out: RequestLogExtractedError = { error_code: null, fix: null, message: null, jsonrpc_error_code: null };
  const root = asRecord(payload);
  if (!root) return out;
  const err = asRecord(root.error);
  const errData = asRecord(err?.data);
  if (root.jsonrpc && err) {
    const code = typeof err.code === "number" && Number.isFinite(err.code) ? err.code : null;
    out.jsonrpc_error_code = code;
    out.error_code =
      normalizeErrorCode(errData?.error_code) ??
      normalizeErrorCode(errData?.code) ??
      (code !== null ? `jsonrpc_${code < 0 ? `n${Math.abs(code)}` : code}` : null);
    out.fix = pickString(errData, ["fix", "fix_hint", "hint"], 400);
    out.message = pickString(err, ["message"], 240);
    return out;
  }
  const result = asRecord(root.result);
  if (root.jsonrpc && result?.isError === true) {
    const structured = asRecord(result.structuredContent);
    out.error_code = normalizeErrorCode(structured?.error_code) ?? normalizeErrorCode(structured?.error) ?? "tool_error";
    out.fix = pickString(structured, ["fix", "fix_hint", "hint"], 400);
    return out;
  }
  out.error_code =
    normalizeErrorCode(root.error_code) ??
    normalizeErrorCode(root.code) ??
    normalizeErrorCode(err?.code) ??
    normalizeErrorCode(err?.type) ??
    normalizeErrorCode(root.error);
  out.fix = pickString(root, ["fix", "fix_hint", "hint"], 400) ?? pickString(err, ["fix", "fix_hint", "hint"], 400);
  out.message =
    pickString(root, ["message"], 240) ??
    pickString(err, ["message"], 240) ??
    (typeof root.error === "string" && !normalizeErrorCode(root.error) ? scrubRequestLogString(root.error, 240) : null);
  return out;
}

function withRequestIdHeader(response: Response, header: string, requestId: string): Response {
  const apply = (headers: Headers): void => {
    headers.set(header, requestId);
    const existing = headers.get("Access-Control-Expose-Headers");
    const names = (existing ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!names.some((n) => n === "*" || n.toLowerCase() === header.toLowerCase())) {
      names.push(header);
      headers.set("Access-Control-Expose-Headers", names.join(", "));
    }
  };
  try {
    apply(response.headers);
    return response;
  } catch {
    const cloned = new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: new Headers(response.headers),
    });
    apply(cloned.headers);
    return cloned;
  }
}

/**
 * Request logger middleware for Pages Functions style `onRequest` chains:
 * `export const onRequest = [createRequestLoggerMiddleware({...}), otherMiddleware]`.
 */
export function createRequestLoggerMiddleware<C extends RequestLoggerContext = RequestLoggerContext>(
  options: RequestLoggerMiddlewareOptions<C> = {},
): (context: C) => Promise<Response> {
  const header = (options.requestIdHeader ?? "x-request-id").trim().toLowerCase() || "x-request-id";
  const maxBodyBytes = Math.max(256, options.maxBodyBytes ?? 8192);
  const now = options.now ?? Date.now;
  const genId = options.generateId ?? generateRequestLogId;

  const resolveStore = (ctx: C): RequestLogStore | null => {
    const s = options.store;
    if (!s) return null;
    if (typeof s === "function") {
      try {
        return s(ctx) ?? null;
      } catch (err) {
        options.onError?.(err, "write");
        return null;
      }
    }
    return s;
  };
  const resolveSinks = (ctx: C): RequestLogSink[] => {
    const s = options.sinks;
    if (!s) return [];
    if (typeof s === "function") {
      try {
        return s(ctx) ?? [];
      } catch (err) {
        options.onError?.(err, "sink");
        return [];
      }
    }
    return s;
  };

  return async (context: C): Promise<Response> => {
    const request = context.request;
    const method = request.method.toUpperCase();
    if (method === "OPTIONS") return context.next();

    const inbound = request.headers.get(header);
    const requestId = isSafeRequestId(inbound) ? inbound : genId();
    if (!context.data || typeof context.data !== "object") {
      try {
        (context as RequestLoggerContext).data = {};
      } catch {
        /* readonly context */
      }
    }
    if (context.data) context.data.requestId = requestId;

    const startedAt = now();
    let response: Response | null = null;
    let thrown: unknown = null;
    let didThrow = false;
    try {
      response = await context.next();
    } catch (err) {
      thrown = err;
      didThrow = true;
    }
    if (!didThrow && !response) {
      response = new Response(null, { status: 500 });
    }
    const durationMs = Math.max(0, Math.round(now() - startedAt));
    const status = didThrow || !response ? 500 : response.status;

    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      url = new URL("http://invalid.local/");
    }
    let source: RequestLogSource;
    try {
      source = options.resolveSource ? options.resolveSource(context, url) : defaultRequestLogSource(request, url);
    } catch {
      source = "api";
    }
    const path = scrubRequestLogString(url.pathname, 256);

    let shouldWrite = true;
    if (status < 400 && options.shouldLog) {
      try {
        shouldWrite = options.shouldLog({ request, url, method, path, status, source }) !== false;
      } catch {
        shouldWrite = true;
      }
    }

    if (shouldWrite) {
      let actor: RequestLogActorInfo | null | undefined;
      try {
        actor = options.resolveActor ? options.resolveActor(context, response) : defaultResolveRequestLogActor(context);
      } catch {
        actor = null;
      }
      let route: string | null;
      try {
        route = options.resolveRoute ? options.resolveRoute(url, context) : defaultRequestLogRoute(url);
      } catch {
        route = null;
      }
      const createdAt = new Date(startedAt).toISOString();
      const needsBody = !didThrow && !!response && (status >= 400 || source === "mcp");
      const bodyClone = needsBody && response && response.body && !response.bodyUsed ? safeClone(response) : null;
      const thrownMessage = didThrow ? errorMessage(thrown) : null;
      const userAgent = sanitizeUserAgent(request.headers.get("user-agent"));
      const queryKeys = Array.from(new Set(url.searchParams.keys())).slice(0, 20);
      const store = resolveStore(context);
      const sinks = resolveSinks(context);

      const task = (async () => {
        let extracted: RequestLogExtractedError = { error_code: null, fix: null, message: null, jsonrpc_error_code: null };
        if (bodyClone) {
          try {
            const ct = bodyClone.headers.get("content-type") ?? "";
            const text = await readCappedText(bodyClone, maxBodyBytes);
            if (text && (ct.includes("json") || /^\s*[{[]/.test(text))) {
              extracted = extractRequestLogErrorInfo(JSON.parse(text));
            }
          } catch (err) {
            options.onError?.(err, "extract");
          }
        }
        const errorCode = didThrow
          ? "internal_server_error"
          : status >= 400
            ? extracted.error_code ?? defaultErrorCodeForStatus(status)
            : extracted.error_code;
        const fixHint =
          (extracted.fix ? scrubRequestLogString(extracted.fix, 400) : null) ??
          resolveDefaultFixHint(errorCode, { locale: options.fixHintLocale, overrides: options.fixHints });
        const detailInput: Record<string, unknown> = { ...(actor?.detail ?? {}) };
        if (queryKeys.length) detailInput.query_keys = queryKeys;
        if (extracted.message) detailInput.error_message = extracted.message;
        if (extracted.jsonrpc_error_code !== null) detailInput.jsonrpc_error_code = extracted.jsonrpc_error_code;
        if (thrownMessage) detailInput.error_message = scrubRequestLogString(thrownMessage, 240);
        const entry: RequestLogEntry = {
          id: genId(),
          request_id: requestId,
          created_at: createdAt,
          method,
          path,
          route: route ? scrubRequestLogString(route, 256) : null,
          status,
          status_class: classifyStatusClass(status),
          duration_ms: durationMs,
          error_code: errorCode,
          fix_hint: fixHint,
          source,
          actor_type: actor?.actor_type ?? null,
          actor_name: actor?.actor_name ?? null,
          api_key_id: actor?.api_key_id ?? null,
          api_key_name: actor?.api_key_name ?? null,
          tenant_scope: actor?.tenant_scope ?? null,
          mcp_tool: actor?.mcp_tool ?? null,
          user_agent: userAgent,
          detail: sanitizeRequestLogDetail(detailInput),
        };
        const writes: Promise<unknown>[] = [];
        if (store) {
          writes.push(
            Promise.resolve()
              .then(() => store.insert(entry))
              .catch((err) => options.onError?.(err, "write")),
          );
        }
        for (const sink of sinks) {
          writes.push(
            Promise.resolve()
              .then(() => sink(entry))
              .catch((err) => options.onError?.(err, "sink")),
          );
        }
        await Promise.allSettled(writes);
        return entry;
      })().catch((err) => {
        options.onError?.(err, "write");
        return null;
      });

      if (typeof context.waitUntil === "function") {
        try {
          context.waitUntil(task);
        } catch {
          void task;
        }
      } else {
        void task;
      }
    }

    if (didThrow) throw thrown;
    return withRequestIdHeader(response as Response, header, requestId);
  };
}

function safeClone(response: Response): Response | null {
  try {
    return response.clone();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// REST handlers
// ---------------------------------------------------------------------------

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
  transformEntry?: (entry: RequestLogEntry & { trace_url?: string | null }, context: C) => Record<string, unknown>;
  maxLimit?: number;
}

export interface RequestLogsHandlers<C extends RequestLogsHandlerContext = RequestLogsHandlerContext> {
  handleList(context: C): Promise<Response>;
  handleGetById(context: C, id: string): Promise<Response>;
  buildTraceExplorerUrl(entry: Pick<RequestLogEntry, "request_id" | "created_at">, baseUrl: string): string;
}

function noStoreJson(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/** Builds a trace explorer link: replaces `{request_id}` / `{from}` / `{to}` or appends a `request.id` search. */
export function buildRequestLogTraceUrl(
  entry: Pick<RequestLogEntry, "request_id" | "created_at">,
  baseUrl: string,
  windowMs = 15 * 60_000,
): string {
  const created = Date.parse(entry.created_at);
  const center = Number.isNaN(created) ? Date.now() : created;
  const from = String(center - windowMs);
  const to = String(center + windowMs);
  const rid = encodeURIComponent(entry.request_id);
  if (/\{request_id\}/.test(baseUrl)) {
    return baseUrl.replace(/\{request_id\}/g, rid).replace(/\{from\}/g, from).replace(/\{to\}/g, to);
  }
  const url = new URL(baseUrl);
  url.searchParams.set("where", `request.id:"${entry.request_id}"`);
  url.searchParams.set("whereLanguage", "lucene");
  url.searchParams.set("from", from);
  url.searchParams.set("to", to);
  return url.toString();
}

/** Converts URLSearchParams into a `RequestLogQuery` (accepts `status_class`, `request_id`→`q`, `window`→`since`). */
export function requestLogQueryFromSearchParams(params: URLSearchParams): RequestLogQuery {
  const get = (...names: string[]): string | null => {
    for (const n of names) {
      const v = params.get(n);
      if (v !== null && v.trim() !== "") return v.trim();
    }
    return null;
  };
  const limit = get("limit");
  const status = get("status");
  return {
    limit: limit ? Number(limit) : undefined,
    cursor: get("cursor", "starting_after"),
    since: get("since", "window", "from"),
    until: get("until", "to"),
    status: status ? Number(status) : null,
    status_class: get("status_class") as StatusClass | null,
    method: get("method"),
    route: get("route"),
    error_code: get("error_code"),
    api_key_id: get("api_key_id"),
    source: get("source") as RequestLogSource | null,
    tenant_scope: get("tenant_scope", "tenant", "brand_slug"),
    q: get("q", "request_id"),
  };
}

export function createRequestLogsHandlers<C extends RequestLogsHandlerContext = RequestLogsHandlerContext>(
  options: RequestLogsHandlersOptions<C>,
): RequestLogsHandlers<C> {
  const maxLimit = Math.min(MAX_LIMIT, Math.max(1, options.maxLimit ?? MAX_LIMIT));
  const getStore = (ctx: C): RequestLogStore | null =>
    typeof options.store === "function" ? options.store(ctx) ?? null : options.store;
  const getTraceBase = (ctx: C): string | null => {
    const t = options.traceExplorerBaseUrl;
    const v = typeof t === "function" ? t(ctx) : t;
    return v && /^https:\/\//i.test(v.trim()) ? v.trim() : null;
  };
  const decorate = (entry: RequestLogEntry, ctx: C): Record<string, unknown> => {
    const base = getTraceBase(ctx);
    const withTrace = { ...entry, trace_url: base ? buildRequestLogTraceUrl(entry, base) : null };
    return options.transformEntry ? options.transformEntry(withTrace, ctx) : withTrace;
  };

  return {
    async handleList(ctx: C): Promise<Response> {
      const store = getStore(ctx);
      if (!store) return noStoreJson({ ...emptyList(), store: "unavailable" }, 200);
      const url = new URL(ctx.request.url);
      const query = requestLogQueryFromSearchParams(url.searchParams);
      if (query.limit !== undefined && Number.isFinite(query.limit)) query.limit = Math.min(maxLimit, query.limit);
      const allowed = options.resolveAllowedTenants?.(ctx);
      if (allowed !== undefined && allowed !== null) query.allowed_tenants = allowed;
      try {
        const result = await store.list(query);
        return noStoreJson({ ...result, data: result.data.map((e) => decorate(e, ctx)) });
      } catch (err) {
        if (err instanceof RequestLogQueryError) {
          return noStoreJson(
            {
              error: "invalid_query",
              field: err.field,
              message: err.message,
              fix: `Correct the \`${err.field}\` query parameter and retry.`,
            },
            400,
          );
        }
        return noStoreJson(
          {
            error: "internal_server_error",
            fix: resolveDefaultFixHint("internal_server_error"),
          },
          500,
        );
      }
    },

    async handleGetById(ctx: C, id: string): Promise<Response> {
      const store = getStore(ctx);
      const key = String(id ?? "").trim();
      if (!store || !LOOKUP_ID_RE.test(key)) {
        return noStoreJson({ error: "not_found", fix: resolveDefaultFixHint("not_found") }, 404);
      }
      const allowed = options.resolveAllowedTenants?.(ctx);
      const entry = await store.getByIdOrRequestId(key, {
        allowed_tenants: allowed === undefined ? null : allowed,
      });
      if (!entry) return noStoreJson({ error: "not_found", fix: resolveDefaultFixHint("not_found") }, 404);
      return noStoreJson({ object: "request_log", data: decorate(entry, ctx) });
    },

    buildTraceExplorerUrl(entry, baseUrl) {
      return buildRequestLogTraceUrl(entry, baseUrl);
    },
  };
}

// ---------------------------------------------------------------------------
// MCP tools
// ---------------------------------------------------------------------------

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

export const REQUEST_LOGS_MCP_TOOL_DEFINITIONS: readonly RequestLogsMcpToolDefinition[] = Object.freeze([
  {
    name: "list_logs",
    description:
      "List recent API request logs (newest first) with status, duration, error_code and fix_hint. Use it to self-diagnose failed calls by x-request-id, route, status class or API key.",
    scope: "read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
        cursor: { type: "string", description: "next_cursor from a previous page" },
        since: { type: "string", description: "ISO-8601 timestamp or window like 1h, 24h, 7d" },
        until: { type: "string" },
        status: { type: "integer", minimum: 100, maximum: 599 },
        status_class: { type: "string", enum: ["2xx", "3xx", "4xx", "5xx"] },
        method: { type: "string" },
        route: { type: "string" },
        error_code: { type: "string" },
        api_key_id: { type: "string" },
        source: { type: "string", enum: [...REQUEST_LOG_SOURCES] },
        tenant_scope: { type: "string" },
        q: { type: "string", description: "Search x-request-id, path, route, error_code" },
      },
    },
  },
  {
    name: "get_log",
    description: "Fetch one request log by its log id or x-request-id, including fix_hint and scrubbed detail.",
    scope: "read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: {
        id: { type: "string", description: "Log id or x-request-id" },
      },
    },
  },
]);

export function createRequestLogsMcpTools<X extends RequestLogsMcpCallContext = RequestLogsMcpCallContext>(
  options: RequestLogsMcpToolsOptions<X>,
): RequestLogsMcpTools<X> {
  const maxLimit = Math.min(MAX_LIMIT, Math.max(1, options.maxLimit ?? 100));
  const getStore = (ctx: X): RequestLogStore | null =>
    typeof options.store === "function" ? options.store(ctx) ?? null : options.store;
  const allowedFor = (ctx: X): readonly string[] | null => {
    const resolved = options.resolveAllowedTenants ? options.resolveAllowedTenants(ctx) : ctx?.allowed_tenants;
    return resolved === undefined ? null : resolved;
  };
  const shape = (entry: RequestLogEntry, ctx: X): Record<string, unknown> =>
    options.transformEntry ? options.transformEntry(entry, ctx) : { ...entry };

  const executors = {
    async list_logs(args: Record<string, unknown>, ctx: X): Promise<Record<string, unknown>> {
      const store = getStore(ctx);
      if (!store) return { ...emptyList(), store: "unavailable" };
      const a = args ?? {};
      const str = (k: string): string | null => (typeof a[k] === "string" ? (a[k] as string) : null);
      const num = (k: string): number | null =>
        typeof a[k] === "number" ? (a[k] as number) : typeof a[k] === "string" && a[k] ? Number(a[k]) : null;
      try {
        const result = await store.list({
          limit: Math.min(maxLimit, num("limit") ?? 20),
          cursor: str("cursor"),
          since: str("since"),
          until: str("until"),
          status: num("status"),
          status_class: str("status_class") as StatusClass | null,
          method: str("method"),
          route: str("route"),
          error_code: str("error_code"),
          api_key_id: str("api_key_id"),
          source: str("source") as RequestLogSource | null,
          tenant_scope: str("tenant_scope"),
          q: str("q") ?? str("request_id"),
          allowed_tenants: allowedFor(ctx),
        });
        return { ...result, data: result.data.map((e) => shape(e, ctx)) };
      } catch (err) {
        if (err instanceof RequestLogQueryError) {
          return { error: "invalid_query", field: err.field, message: err.message };
        }
        throw err;
      }
    },
    async get_log(args: Record<string, unknown>, ctx: X): Promise<Record<string, unknown>> {
      const store = getStore(ctx);
      const id = typeof args?.id === "string" ? args.id : typeof args?.request_id === "string" ? args.request_id : "";
      const entry = store ? await store.getByIdOrRequestId(id, { allowed_tenants: allowedFor(ctx) }) : null;
      if (!entry) return { error: "not_found", fix: resolveDefaultFixHint("not_found") };
      return { object: "request_log", data: shape(entry, ctx) };
    },
  };

  return {
    definitions: REQUEST_LOGS_MCP_TOOL_DEFINITIONS.map((d) => ({ ...d })),
    executors,
    async call(name, args, ctx) {
      if (name === "list_logs") return executors.list_logs(args, ctx);
      if (name === "get_log") return executors.get_log(args, ctx);
      return { error: "unknown_tool", message: `Unknown request log tool "${name}".` };
    },
  };
}

// ---------------------------------------------------------------------------
// Vendor-neutral HTML view
// ---------------------------------------------------------------------------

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

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Framework-agnostic, zero-CDN, minimalist bilingual in-app request inspector (no vendor names). */
export function renderRequestLogsViewHtml(options: RenderRequestLogsViewHtmlOptions = {}): string {
  const locale = options.locale === "en" ? "en" : "zh";
  const t = (zh: string, en: string): string => (locale === "zh" ? zh : en);
  const apiBase = (options.apiBaseUrl ?? "/api/logs").trim().replace(/\/+$/, "") || "/api/logs";
  const title = escapeHtml(options.title?.trim() || t("请求日志", "Request logs"));
  const nonceAttr = options.nonce?.trim() ? ` nonce="${escapeHtml(options.nonce.trim())}"` : "";
  const pageSize = Math.min(MAX_LIMIT, Math.max(5, options.pageSize ?? 50));
  const showExternalTrace =
    options.showExternalTraceLink !== undefined
      ? options.showExternalTraceLink === true
      : options.showTraceLink === true;
  const copy = {
    window: t("时间窗", "Window"),
    source: t("来源", "Source"),
    apiKey: t("密钥 ID", "API key"),
    search: t("搜索 x-request-id、路由或错误码", "Search x-request-id, route, error"),
    all: t("全部", "All"),
    reset: t("重置", "Reset"),
    loadMore: t("加载更多", "Load more"),
    empty: t("没有匹配的请求记录。", "No matching requests."),
    failed: t("加载失败，稍后重试。", "Failed to load. Retry shortly."),
    copy: t("复制", "Copy"),
    copyJson: t("复制 JSON", "Copy JSON"),
    copied: t("已复制", "Copied"),
    fix: t("修复", "Fix"),
    caller: t("调用方", "Caller"),
    tenant: t("租户", "Tenant"),
    tool: t("工具", "Tool"),
    ua: t("客户端", "Agent"),
    filterRoute: t("筛选路由", "Route"),
    filterKey: t("筛选密钥", "Key"),
    filterError: t("筛选错误", "Error"),
    trace: t("外部追踪", "Trace"),
    errors: t("异常", "errors"),
    loading: t("加载中…", "Loading…"),
  };
  const config = JSON.stringify({ apiBase, pageSize, showExternalTrace, copy }).replace(/</g, "\\u003c");

  const styles = `<style${nonceAttr}>
.wi-rl{--bg:#f7f7f5;--card:#fff;--ink:#18181b;--muted:#71717a;--line:#e4e4e7;--soft:#f4f4f5;--ok:#15803d;--warn:#b45309;--err:#b91c1c;--mono:ui-monospace,SFMono-Regular,Menlo,monospace;font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:var(--ink);display:grid;gap:10px}
.wi-rl-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px}
.wi-rl-head h1{margin:0;font-size:16px;font-weight:600;letter-spacing:-.01em}
.wi-rl-summary{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
.wi-rl-bar{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.wi-rl-seg{display:inline-flex;background:var(--soft);padding:2px;border-radius:8px;gap:2px}
.wi-rl-seg button{border:0;background:transparent;color:var(--muted);padding:4px 9px;border-radius:6px;font:500 12px/1.3 inherit;cursor:pointer}
.wi-rl-seg button[aria-pressed="true"]{background:var(--card);color:var(--ink);box-shadow:0 1px 2px rgba(0,0,0,.06)}
.wi-rl-bar select,.wi-rl-bar input{height:30px;padding:0 9px;border:1px solid var(--line);border-radius:7px;font:12px/1 var(--mono);background:var(--card);color:var(--ink)}
.wi-rl-bar select{font-family:inherit;cursor:pointer}
.wi-rl-bar input[name="lkey"]{width:128px}
.wi-rl-bar input[name="lq"]{flex:1 1 200px;min-width:160px}
.wi-rl-reset{height:30px;padding:0 10px;border:0;background:transparent;color:var(--muted);font:500 12px/1 inherit;cursor:pointer;border-radius:7px}
.wi-rl-reset:hover{background:var(--soft);color:var(--ink)}
.wi-rl-list{display:grid;gap:4px}
.wi-rl-row{background:var(--card);border:1px solid var(--line);border-left:3px solid var(--line);border-radius:8px;overflow:hidden}
.wi-rl-row.s2xx{border-left-color:var(--ok)}
.wi-rl-row.s3xx{border-left-color:var(--muted)}
.wi-rl-row.s4xx{border-left-color:var(--warn)}
.wi-rl-row.s5xx{border-left-color:var(--err)}
.wi-rl-row summary{display:grid;grid-template-columns:46px 48px minmax(0,1fr) auto 58px 96px 16px;gap:10px;align-items:center;padding:8px 12px;cursor:pointer;list-style:none}
.wi-rl-row summary:hover{background:#fafafa}
.wi-rl-row summary::-webkit-details-marker{display:none}
.wi-rl-st{font:600 12px/1 var(--mono);font-variant-numeric:tabular-nums}
.wi-rl-st.s2xx{color:var(--ok)}.wi-rl-st.s3xx{color:var(--muted)}.wi-rl-st.s4xx{color:var(--warn)}.wi-rl-st.s5xx{color:var(--err)}
.wi-rl-method{font:600 11px/1 var(--mono);color:var(--muted)}
.wi-rl-main{display:flex;align-items:center;gap:8px;min-width:0}
.wi-rl-path{font:13px/1.3 var(--mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wi-rl-err{font:11px/1.2 var(--mono);color:var(--err);white-space:nowrap}
.wi-rl-caller{font-size:12px;color:var(--muted);max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wi-rl-meta{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
.wi-rl-chev{color:var(--muted);font-size:14px;line-height:1;text-align:center;transition:transform .14s ease}
.wi-rl-row[open] .wi-rl-chev{transform:rotate(90deg)}
.wi-rl-body{border-top:1px solid var(--line);padding:10px 12px;display:grid;gap:8px;background:#fcfcfb}
.wi-rl-actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.wi-rl-rid{font:12px/1.3 var(--mono);color:var(--ink);margin-right:auto;word-break:break-all}
.wi-rl-btn{padding:4px 9px;border-radius:6px;border:1px solid var(--line);background:var(--card);color:var(--ink);font:500 12px/1.2 inherit;cursor:pointer;text-decoration:none}
.wi-rl-btn:hover{background:var(--soft)}
.wi-rl-chips{display:flex;flex-wrap:wrap;gap:5px}
.wi-rl-chip{padding:2px 8px;border-radius:6px;border:1px solid var(--line);background:var(--card);color:var(--muted);font:11px/1.4 var(--mono);cursor:pointer}
.wi-rl-chip:hover{color:var(--ink);border-color:#a1a1aa}
.wi-rl-fix{border-left:3px solid var(--warn);background:var(--soft);padding:7px 10px;border-radius:5px;font-size:12px;color:var(--ink)}
.wi-rl-row.s5xx .wi-rl-fix{border-left-color:var(--err)}
.wi-rl-kv{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12px;color:var(--muted)}
.wi-rl-kv b{color:var(--ink);font-weight:500;font-family:var(--mono)}
.wi-rl-json{margin:0;padding:9px 10px;background:var(--card);border:1px solid var(--line);border-radius:6px;font:12px/1.45 var(--mono);white-space:pre-wrap;word-break:break-word;max-height:280px;overflow:auto}
.wi-rl-more{justify-self:center;padding:6px 14px;border-radius:7px;border:1px solid var(--line);background:var(--card);color:var(--muted);font:500 12px/1.2 inherit;cursor:pointer}
.wi-rl-empty{color:var(--muted);padding:18px;text-align:center;border:1px dashed var(--line);border-radius:8px;font-size:12px}
@media (max-width:640px){.wi-rl-row summary{grid-template-columns:42px minmax(0,1fr) 52px 14px}.wi-rl-row summary .wi-rl-hide-sm{display:none}.wi-rl-bar input[name="lkey"]{flex:1 1 110px}}
</style>`;

  const section = `<section class="wi-rl" data-wi-request-logs>
<div class="wi-rl-head"><h1>${title}</h1><span class="wi-rl-summary" data-rl-counts></span></div>
<form class="wi-rl-bar" data-rl-form>
<input type="hidden" name="lstatus" value="">
<div class="wi-rl-seg" role="group" data-rl-status-seg>
<button type="button" data-status-val="" aria-pressed="true">${escapeHtml(copy.all)}</button>
<button type="button" data-status-val="2xx" aria-pressed="false">2xx</button>
<button type="button" data-status-val="4xx" aria-pressed="false">4xx</button>
<button type="button" data-status-val="5xx" aria-pressed="false">5xx</button>
</div>
<select name="lwin" aria-label="${escapeHtml(copy.window)}"><option value="1h">1h</option><option value="24h" selected>24h</option><option value="7d">7d</option><option value="14d">14d</option></select>
<select name="lsource" aria-label="${escapeHtml(copy.source)}"><option value="">${escapeHtml(copy.source)}: ${escapeHtml(copy.all)}</option><option value="console">Console</option><option value="api">API</option><option value="mcp">MCP</option><option value="webhook">Webhook</option><option value="cron">Cron</option></select>
<input name="lq" placeholder="${escapeHtml(copy.search)}" autocomplete="off" spellcheck="false">
<input name="lkey" placeholder="${escapeHtml(copy.apiKey)}" autocomplete="off" spellcheck="false">
<button type="button" class="wi-rl-reset" data-rl-reset hidden>${escapeHtml(copy.reset)}</button>
</form>
<div class="wi-rl-list" data-rl-list></div>
<button type="button" class="wi-rl-more" data-rl-more hidden>${escapeHtml(copy.loadMore)}</button>
</section>`;

  const script = `<script${nonceAttr}>
(function(){
var C=${config};
var root=document.querySelector("[data-wi-request-logs]");if(!root)return;
var form=root.querySelector("[data-rl-form]"),list=root.querySelector("[data-rl-list]"),counts=root.querySelector("[data-rl-counts]"),more=root.querySelector("[data-rl-more]"),resetBtn=root.querySelector("[data-rl-reset]"),seg=root.querySelector("[data-rl-status-seg]");
var KEYS=["lwin","lstatus","lsource","lkey","lq"],cursor=null,inFlight=false,timer=null;
function el(tag,cls,text){var n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=String(text);return n;}
function normTok(s){return String(s||"").trim().toLowerCase().replace(/[^a-z0-9\\u4e00-\\u9fff]+/g,"");}
function collapseColon(s){if(!s)return null;var t=String(s).trim();var i=t.indexOf(":");if(i>0&&t.indexOf(":",i+1)===-1){var a=t.slice(0,i).trim(),b=t.slice(i+1).trim(),an=normTok(a);if(an&&an===normTok(b))return a;}return t||null;}
function dedupeCaller(e){var k=collapseColon(e.api_key_name),a=collapseColon(e.actor_name),t=collapseColon(e.actor_type);if(k&&a){var kn=normTok(k);return kn&&kn===normTok(a)?k:k+" · "+a;}return k||a||t||null;}
function syncSeg(){var v=form.elements.lstatus.value;seg.querySelectorAll("[data-status-val]").forEach(function(b){b.setAttribute("aria-pressed",b.getAttribute("data-status-val")===v?"true":"false");});}
function syncReset(){var dirty=form.elements.lwin.value!=="24h"||!!form.elements.lstatus.value||!!form.elements.lsource.value||!!form.elements.lkey.value.trim()||!!form.elements.lq.value.trim();resetBtn.hidden=!dirty;}
function hydrateStateFromUrl(){var p=new URLSearchParams(location.search);KEYS.forEach(function(k){var f=form.elements[k];if(f)f.value=p.get(k)||(k==="lwin"?"24h":"");});syncSeg();syncReset();}
function writeUrl(push){var p=new URLSearchParams(location.search);KEYS.forEach(function(k){var v=form.elements[k].value.trim();if(v&&!(k==="lwin"&&v==="24h"))p.set(k,v);else p.delete(k);});var q=p.toString();var u=location.pathname+(q?"?"+q:"")+location.hash;if(u!==location.pathname+location.search+location.hash)history[push?"pushState":"replaceState"](null,"",u);syncReset();}
function apiUrl(){var p=new URLSearchParams();p.set("limit",String(C.pageSize));var m={lwin:"since",lstatus:"status_class",lsource:"source",lkey:"api_key_id",lq:"q"};KEYS.forEach(function(k){var v=form.elements[k].value.trim();if(v)p.set(m[k],v);});if(cursor)p.set("cursor",cursor);return C.apiBase+"?"+p.toString();}
function shortTime(iso){var d=new Date(iso);if(isNaN(d.getTime()))return "";var pad=function(n){return n<10?"0"+n:String(n);};return pad(d.getMonth()+1)+"-"+pad(d.getDate())+" "+pad(d.getHours())+":"+pad(d.getMinutes())+":"+pad(d.getSeconds());}
function renderCounts(c){counts.textContent="";if(!c)return;var win=form.elements.lwin.value||"24h";var errs=(c["4xx"]||0)+(c["5xx"]||0);counts.textContent=(c.total||0)+" · "+win+(errs?" · "+errs+" "+C.copy.errors:"");}
function copyText(btn,text,orig){var done=function(){btn.textContent=C.copy.copied;setTimeout(function(){btn.textContent=orig;},1200);};if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(text).then(done,done);else done();}
function row(e){var sc=e.status_class||"5xx";var d=el("details","wi-rl-row s"+sc);var s=el("summary");
s.appendChild(el("span","wi-rl-st s"+sc,e.status));
s.appendChild(el("span","wi-rl-method wi-rl-hide-sm",e.method));
var main=el("span","wi-rl-main");main.appendChild(el("span","wi-rl-path",e.route||e.path));if(e.error_code)main.appendChild(el("span","wi-rl-err",e.error_code));s.appendChild(main);
var caller=dedupeCaller(e);s.appendChild(el("span","wi-rl-caller wi-rl-hide-sm",caller||""));
s.appendChild(el("span","wi-rl-meta",(e.duration_ms||0)+" ms"));
s.appendChild(el("span","wi-rl-meta wi-rl-hide-sm",shortTime(e.created_at)));
var ch=el("span","wi-rl-chev","\\u203a");ch.setAttribute("aria-hidden","true");s.appendChild(ch);d.appendChild(s);
var b=el("div","wi-rl-body");
var act=el("div","wi-rl-actions");
act.appendChild(el("span","wi-rl-rid","x-request-id: "+e.request_id));
var cp=el("button","wi-rl-btn",C.copy.copy);cp.type="button";cp.setAttribute("data-copy-request-id",e.request_id);act.appendChild(cp);
var cj=el("button","wi-rl-btn",C.copy.copyJson);cj.type="button";cj.setAttribute("data-copy-json",JSON.stringify(e));act.appendChild(cj);
if(C.showExternalTrace&&e.trace_url&&/^https:\\/\\//.test(e.trace_url)){var a=el("a","wi-rl-btn",C.copy.trace);a.href=e.trace_url;a.target="_blank";a.rel="noopener noreferrer";act.appendChild(a);}
b.appendChild(act);
var chips=[];if(e.route)chips.push([C.copy.filterRoute+": "+e.route,"lq",e.route]);if(e.api_key_id)chips.push([C.copy.filterKey+": "+e.api_key_id,"lkey",e.api_key_id]);if(e.error_code)chips.push([C.copy.filterError+": "+e.error_code,"lq",e.error_code]);
if(chips.length){var cw=el("div","wi-rl-chips");chips.forEach(function(c){var bt=el("button","wi-rl-chip",c[0]);bt.type="button";bt.setAttribute("data-filter-key",c[1]);bt.setAttribute("data-filter-val",c[2]);cw.appendChild(bt);});b.appendChild(cw);}
if(e.fix_hint){var fx=el("div","wi-rl-fix");fx.appendChild(el("strong",null,C.copy.fix+": "));fx.appendChild(document.createTextNode(e.fix_hint));b.appendChild(fx);}
var kv=[];if(e.source)kv.push([C.copy.source,e.source]);if(caller)kv.push([C.copy.caller,caller]);if(e.tenant_scope)kv.push([C.copy.tenant,e.tenant_scope]);if(e.mcp_tool)kv.push([C.copy.tool,e.mcp_tool]);if(e.user_agent)kv.push([C.copy.ua,e.user_agent]);
if(kv.length){var kvw=el("div","wi-rl-kv");kv.forEach(function(p){var sp=el("span");sp.appendChild(document.createTextNode(p[0]+" "));sp.appendChild(el("b",null,p[1]));kvw.appendChild(sp);});b.appendChild(kvw);}
if(e.detail&&typeof e.detail==="object"&&Object.keys(e.detail).length){b.appendChild(el("pre","wi-rl-json",JSON.stringify(e.detail,null,2)));}
d.appendChild(b);return d;}
function load(reset){if(inFlight&&!reset)return;inFlight=true;if(reset){cursor=null;list.textContent="";list.appendChild(el("div","wi-rl-empty",C.copy.loading));}
fetch(apiUrl(),{credentials:"same-origin",headers:{Accept:"application/json"}}).then(function(r){if(!r.ok)throw new Error(String(r.status));return r.json();}).then(function(j){inFlight=false;if(reset)list.textContent="";renderCounts(j.counts);(j.data||[]).forEach(function(e){list.appendChild(row(e));});if(!list.children.length)list.appendChild(el("div","wi-rl-empty",C.copy.empty));cursor=j.has_more?j.next_cursor:null;more.hidden=!cursor;}).catch(function(){inFlight=false;if(reset)list.textContent="";list.appendChild(el("div","wi-rl-empty",C.copy.failed));more.hidden=true;});}
form.addEventListener("submit",function(ev){ev.preventDefault();writeUrl(true);load(true);});
form.addEventListener("change",function(ev){if(ev.target&&ev.target.tagName==="SELECT"){writeUrl(true);load(true);}});
form.addEventListener("input",function(ev){if(ev.target&&ev.target.tagName==="INPUT"){clearTimeout(timer);timer=setTimeout(function(){writeUrl(false);load(true);},260);}});
seg.addEventListener("click",function(ev){var b=ev.target&&ev.target.closest?ev.target.closest("[data-status-val]"):null;if(!b)return;form.elements.lstatus.value=b.getAttribute("data-status-val")||"";syncSeg();writeUrl(true);load(true);});
resetBtn.addEventListener("click",function(){form.elements.lwin.value="24h";form.elements.lstatus.value="";form.elements.lsource.value="";form.elements.lkey.value="";form.elements.lq.value="";syncSeg();writeUrl(true);load(true);});
more.addEventListener("click",function(){if(cursor&&!inFlight)load(false);});
if(typeof IntersectionObserver==="function"&&more){var io=new IntersectionObserver(function(entries){if(entries.some(function(e){return e.isIntersecting;})&&cursor&&!inFlight){load(false);}},{rootMargin:"480px 0px"});io.observe(more);}
root.addEventListener("click",function(ev){var t=ev.target&&ev.target.closest?ev.target.closest("[data-copy-request-id],[data-copy-json],[data-filter-key]"):null;if(!t)return;ev.preventDefault();if(t.hasAttribute("data-copy-request-id")){copyText(t,t.getAttribute("data-copy-request-id")||"",C.copy.copy);return;}if(t.hasAttribute("data-copy-json")){copyText(t,t.getAttribute("data-copy-json")||"",C.copy.copyJson);return;}var fk=t.getAttribute("data-filter-key"),fv=t.getAttribute("data-filter-val")||"";if(fk&&form.elements[fk]){form.elements[fk].value=fv;writeUrl(true);load(true);}});
window.addEventListener("popstate",function(){hydrateStateFromUrl();load(true);});
hydrateStateFromUrl();load(true);
})();
</script>`;

  if (options.fragment) return `${styles}\n${section}\n${script}`;
  return `<!doctype html>
<html lang="${locale === "zh" ? "zh-CN" : "en"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
${styles}
</head>
<body style="margin:0;padding:20px;background:#f7f7f5">
${section}
${script}
</body>
</html>`;
}
