/**
 * Zero-runtime-dependency Authenticated Recon Trap, Graduated Auto-Circuit-Breaker,
 * and Admin UI Observability module for Cloudflare Workers/Pages, Next.js App Router/Edge,
 * Better Auth, Apollo Server v4, and Node.js.
 */

export type ReconSignalKind =
  | "graphql_introspection"
  | "honeypot_route"
  | "cross_tenant_idor"
  | "unknown_graphql_operation"
  | "malformed_enum_probe"
  | "unknown_api_404";

export type ReconGuardMode = "enforce" | "monitor";
export type ReconAction = "allow" | "throttle" | "suspend";
export type ReconAuditEventType =
  | "signal"
  | "throttle"
  | "alert"
  | "suspend"
  | "unsuspend"
  | "config_update";

export const DEFAULT_RECON_WEIGHTS: Readonly<Record<ReconSignalKind, number>> = Object.freeze({
  graphql_introspection: 100,
  honeypot_route: 100,
  cross_tenant_idor: 100,
  unknown_graphql_operation: 60,
  malformed_enum_probe: 30,
  unknown_api_404: 25,
});

export const DEFAULT_HONEYPOT_PATHS: readonly string[] = Object.freeze([
  "/api/internal/schema",
  "/api/v1/debug",
  "/.env",
  "/wp-login.php",
  "/api/admin/export-all",
]);

export const DEFAULT_GRAPHQL_PATHS: readonly string[] = Object.freeze([
  "/graphql",
  "/api/graphql",
]);

const DEFAULT_WINDOW_SEC = 600;
const DEFAULT_SUSPEND_TTL_SEC = 86_400;
const DEFAULT_THROTTLE_THRESHOLD = 50;
const DEFAULT_SUSPEND_THRESHOLD = 100;
const DEFAULT_MAX_AUDIT_EVENTS = 100;
const DEFAULT_MAX_BODY_BYTES = 128 * 1024;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export interface ReconSignalMatch {
  kind: ReconSignalKind;
  weight: number;
  reason: string;
  detail?: string;
}

export interface ReconRecordedSignal {
  kind: ReconSignalKind;
  weight: number;
  atMs: number;
  reason: string;
  detail?: string;
}

export interface ReconActorState {
  actorId: string;
  score: number;
  windowStartMs: number;
  windowExpiresAtMs: number;
  signals: ReconRecordedSignal[];
  alertedInWindow: boolean;
  suspended: boolean;
  suspendedAtMs?: number;
  incidentId?: string;
  suspendReason?: string;
  lastSeenAtMs: number;
}

export interface ReconAuditEvent {
  id: string;
  atMs: number;
  actorId: string;
  type: ReconAuditEventType;
  mode: ReconGuardMode;
  action?: ReconAction;
  wouldAction?: ReconAction;
  score?: number;
  signals?: ReconSignalKind[];
  incidentId?: string;
  pathname?: string;
  reason?: string;
}

export interface ReconRuntimeConfigPatch {
  mode?: ReconGuardMode;
  windowSec?: number;
  throttleThreshold?: number;
  suspendThreshold?: number;
  honeypotPaths?: string[];
  allowLocalhost?: boolean;
}

export interface ReconActiveConfig {
  mode: ReconGuardMode;
  windowSec: number;
  suspendTtlSec: number;
  throttleThreshold: number;
  suspendThreshold: number;
  allowLocalhost: boolean;
  honeypotPaths: string[];
  graphqlPaths: string[];
  weights: Record<ReconSignalKind, number>;
  allowedOperationsCount: number;
}

export interface ReconRiskStore {
  getActor(actorId: string): Promise<ReconActorState | null>;
  setActor(actorId: string, state: ReconActorState, ttlSec: number): Promise<void>;
  deleteActor(actorId: string): Promise<void>;
  listActors?(limit?: number): Promise<ReconActorState[]>;
  appendAuditEvent?(event: ReconAuditEvent, maxEvents?: number): Promise<void>;
  listAuditEvents?(limit?: number): Promise<ReconAuditEvent[]>;
  getRuntimeConfig?(): Promise<ReconRuntimeConfigPatch | null>;
  setRuntimeConfig?(patch: ReconRuntimeConfigPatch): Promise<void>;
}

export interface ExplicitReconSignalInput {
  kind: ReconSignalKind;
  reason?: string;
  detail?: string;
}

export interface ReconEvaluationInput {
  pathname: string;
  method?: string;
  hostname?: string;
  query?: string | URLSearchParams | Record<string, string | undefined>;
  body?: string | Record<string, unknown> | unknown[] | null;
  graphqlOperationName?: string;
  graphqlQuery?: string;
  isGraphqlEndpoint?: boolean;
  explicitSignals?: Array<ReconSignalKind | ExplicitReconSignalInput>;
}

export interface ReconDetectorOptions {
  allowLocalhost?: boolean;
  honeypotPaths?: readonly string[];
  graphqlPaths?: readonly string[];
  allowedOperations?: Iterable<string>;
  weights?: Partial<Record<ReconSignalKind, number>>;
}

export interface ReconEvaluationResult {
  matchedSignals: ReconSignalMatch[];
  scoreDelta: number;
  normalizedPathname: string;
  isLocalhostBypassed: boolean;
}

export interface ReconDecision {
  actorId: string;
  mode: ReconGuardMode;
  action: ReconAction;
  wouldAction: ReconAction;
  enforced: boolean;
  score: number;
  scoreDelta: number;
  matchedSignals: ReconSignalMatch[];
  windowExpiresAtMs: number;
  incidentId?: string;
  alreadySuspended?: boolean;
}

export interface ReconGuardRequestContext {
  actorId: string;
  pathname?: string;
  hostname?: string;
  graphqlOperationName?: string;
  graphqlQuery?: string;
  isGraphqlEndpoint?: boolean;
  bodyText?: string;
  explicitSignals?: Array<ReconSignalKind | ExplicitReconSignalInput>;
}

export interface ReconGuardRequestResult {
  decision: ReconDecision;
  response?: Response;
}

export interface ReconAlertContext {
  actorId: string;
  decision: ReconDecision;
  pathname?: string;
}

export interface ReconSuspendContext {
  actorId: string;
  incidentId: string;
  decision: ReconDecision;
  pathname?: string;
  appealUrl: string;
}

export interface ReconGuardOptions {
  store?: ReconRiskStore;
  mode?: ReconGuardMode;
  weights?: Partial<Record<ReconSignalKind, number>>;
  windowSec?: number;
  suspendTtlSec?: number;
  throttleThreshold?: number;
  suspendThreshold?: number;
  honeypotPaths?: readonly string[];
  graphqlPaths?: readonly string[];
  allowLocalhost?: boolean;
  allowedOperations?: Iterable<string>;
  appealUrl?: string;
  suspendedMessage?: string;
  throttledMessage?: string;
  maxAuditEvents?: number;
  maxBodyBytes?: number;
  onAlert?: (context: ReconAlertContext) => void | Promise<void>;
  onSuspend?: (context: ReconSuspendContext) => void | Promise<void>;
  onHookError?: (hook: "onAlert" | "onSuspend", error: unknown) => void;
  now?: () => number;
  generateIncidentId?: () => string;
}

export interface ReconPublicActorSummary {
  actorId: string;
  score: number;
  suspended: boolean;
  suspendedAtMs?: number;
  incidentId?: string;
  suspendReason?: string;
  windowExpiresAtMs: number;
  lastSeenAtMs: number;
  recentSignals: ReconSignalKind[];
}

export interface ReconGuardStatusSnapshot {
  ok: true;
  generatedAtMs: number;
  config: ReconActiveConfig;
  summary: {
    suspendedCount: number;
    elevatedRiskCount: number;
    auditEventCount: number;
  };
  suspendedActors: ReconPublicActorSummary[];
  topRiskActors: ReconPublicActorSummary[];
  recentEvents: ReconAuditEvent[];
}

export interface ReconSimulationResult {
  ok: true;
  dryRun: true;
  matchedSignals: ReconSignalMatch[];
  scoreDelta: number;
  verdict: ReconAction;
  effectiveAction: ReconAction;
  mode: ReconGuardMode;
  normalizedPathname: string;
}

export interface ReconUnsuspendResult {
  ok: true;
  actorId: string;
  cleared: boolean;
  previousIncidentId?: string;
  reason: string;
}

export interface ReconGuard {
  guardRequest(request: Request, ctx: ReconGuardRequestContext): Promise<ReconGuardRequestResult>;
  recordSignal(
    actorId: string,
    kind: ReconSignalKind,
    options?: { pathname?: string; reason?: string; detail?: string },
  ): Promise<ReconDecision>;
  recordReconSignal(
    actorId: string,
    kind: ReconSignalKind,
    options?: { pathname?: string; reason?: string; detail?: string },
  ): Promise<ReconDecision>;
  evaluateInput(actorId: string, input: ReconEvaluationInput): Promise<ReconDecision>;
  simulate(input: ReconEvaluationInput): Promise<ReconSimulationResult>;
  unsuspend(
    actorId: string,
    options?: { reason?: string; adminId?: string },
  ): Promise<ReconUnsuspendResult>;
  getActor(actorId: string): Promise<ReconActorState | null>;
  getConfig(): Promise<ReconActiveConfig>;
  updateConfig(patch: ReconRuntimeConfigPatch, adminId?: string): Promise<ReconActiveConfig>;
  getStatus(options?: { limit?: number }): Promise<ReconGuardStatusSnapshot>;
  buildBlockResponse(decision: ReconDecision): Response | undefined;
}

// ---------------------------------------------------------------------------
// Internal helpers (kept private to avoid export collisions in src/index.ts)
// ---------------------------------------------------------------------------

function normalizePathname(raw: string): string {
  const withoutQuery = (raw || "/").split("?")[0] ?? "/";
  let decoded = withoutQuery;
  try {
    decoded = decodeURIComponent(withoutQuery);
  } catch {
    decoded = withoutQuery;
  }
  const collapsed = decoded.replace(/\/{2,}/g, "/").trim().toLowerCase();
  if (!collapsed || collapsed === "/") return "/";
  const withLead = collapsed.startsWith("/") ? collapsed : `/${collapsed}`;
  return withLead.endsWith("/") ? withLead.slice(0, -1) : withLead;
}

function isLocalHostname(hostname: string | undefined): boolean {
  if (!hostname) return false;
  return LOCAL_HOSTS.has(hostname.trim().toLowerCase());
}

function sanitizeText(value: string | undefined, maxLen = 96): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.replace(/[\r\n\t]+/g, " ").trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, maxLen);
}

function createId(prefix: string, nowMs: number): string {
  const bytes = new Uint8Array(6);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return `${prefix}_${nowMs.toString(36)}_${hex}`;
}

function makeNoStoreJson(
  payload: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

function stripGraphqlLiteralsAndComments(source: string): string {
  // Replace GraphQL block strings, quoted strings, and # comments with spaces
  // so user-authored string arguments containing "__schema" or "__type(" never false-positive.
  let out = "";
  let i = 0;
  const len = source.length;
  while (i < len) {
    const ch = source[i];
    if (ch === "#") {
      while (i < len && source[i] !== "\n") i += 1;
      out += " ";
      continue;
    }
    if (ch === '"' && source[i + 1] === '"' && source[i + 2] === '"') {
      i += 3;
      while (i < len) {
        if (source[i] === "\\" && source[i + 1] === '"' && source[i + 2] === '"' && source[i + 3] === '"') {
          i += 4;
          continue;
        }
        if (source[i] === '"' && source[i + 1] === '"' && source[i + 2] === '"') {
          i += 3;
          break;
        }
        i += 1;
      }
      out += ' "" ';
      continue;
    }
    if (ch === '"') {
      i += 1;
      while (i < len) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      out += ' "" ';
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

interface ExtractedGraphqlOp {
  query?: string;
  operationName?: string;
}

function parseQueryParams(
  query: ReconEvaluationInput["query"],
): URLSearchParams | null {
  if (!query) return null;
  if (query instanceof URLSearchParams) return query;
  if (typeof query === "string") {
    const trimmed = query.startsWith("?") ? query.slice(1) : query;
    return trimmed ? new URLSearchParams(trimmed) : null;
  }
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (typeof v === "string") params.set(k, v);
  }
  return params;
}

function extractGraphqlOperations(
  input: ReconEvaluationInput,
  pathIsGraphql: boolean,
): ExtractedGraphqlOp[] {
  const ops: ExtractedGraphqlOp[] = [];

  if (typeof input.graphqlQuery === "string" || typeof input.graphqlOperationName === "string") {
    ops.push({
      query: input.graphqlQuery,
      operationName: input.graphqlOperationName,
    });
  }

  const params = parseQueryParams(input.query);
  if (params) {
    const q = params.get("query") ?? undefined;
    const opName = params.get("operationName") ?? undefined;
    if (q || (pathIsGraphql && opName)) {
      ops.push({ query: q, operationName: opName });
    }
  }

  const rawBody = input.body;
  if (rawBody !== undefined && rawBody !== null) {
    let parsed: unknown = rawBody;
    if (typeof rawBody === "string") {
      const trimmed = rawBody.trim();
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          if (pathIsGraphql || input.isGraphqlEndpoint) {
            ops.push({ query: trimmed });
          }
          parsed = null;
        }
      } else if ((pathIsGraphql || input.isGraphqlEndpoint) && trimmed.length > 0) {
        ops.push({ query: trimmed });
        parsed = null;
      } else {
        parsed = null;
      }
    }

    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && typeof item === "object" && !Array.isArray(item)) {
          const rec = item as Record<string, unknown>;
          const q = typeof rec.query === "string" ? rec.query : undefined;
          const opName = typeof rec.operationName === "string" ? rec.operationName : undefined;
          if (q || (pathIsGraphql && opName)) {
            ops.push({ query: q, operationName: opName });
          }
        }
      }
    } else if (parsed && typeof parsed === "object") {
      const rec = parsed as Record<string, unknown>;
      const q = typeof rec.query === "string" ? rec.query : undefined;
      const opName = typeof rec.operationName === "string" ? rec.operationName : undefined;
      if (q || (pathIsGraphql && opName)) {
        ops.push({ query: q, operationName: opName });
      }
    }
  }

  return ops;
}

const INTROSPECTION_RE = /\b__schema\b|\b__type\s*\(/;
const OPERATION_NAME_RE = /^\s*(?:query|mutation|subscription)\s+([A-Za-z_][A-Za-z0-9_]*)\b/;

function resolveOperationName(op: ExtractedGraphqlOp, strippedQuery: string): string | null {
  if (typeof op.operationName === "string" && op.operationName.trim()) {
    return op.operationName.trim();
  }
  const match = OPERATION_NAME_RE.exec(strippedQuery);
  return match?.[1] ?? null;
}

function defaultReasonForSignal(kind: ReconSignalKind): string {
  switch (kind) {
    case "graphql_introspection":
      return "GraphQL schema introspection probe detected";
    case "honeypot_route":
      return "Honeypot decoy route accessed";
    case "cross_tenant_idor":
      return "Cross-tenant authorization boundary probe detected";
    case "unknown_graphql_operation":
      return "Unallowlisted GraphQL operation requested";
    case "malformed_enum_probe":
      return "Malformed enum or input boundary probe detected";
    case "unknown_api_404":
      return "Unknown API route enumeration probe (404)";
  }
}

function resolveWeights(
  overrides?: Partial<Record<ReconSignalKind, number>>,
): Record<ReconSignalKind, number> {
  return {
    graphql_introspection:
      overrides?.graphql_introspection ?? DEFAULT_RECON_WEIGHTS.graphql_introspection,
    honeypot_route: overrides?.honeypot_route ?? DEFAULT_RECON_WEIGHTS.honeypot_route,
    cross_tenant_idor: overrides?.cross_tenant_idor ?? DEFAULT_RECON_WEIGHTS.cross_tenant_idor,
    unknown_graphql_operation:
      overrides?.unknown_graphql_operation ?? DEFAULT_RECON_WEIGHTS.unknown_graphql_operation,
    malformed_enum_probe:
      overrides?.malformed_enum_probe ?? DEFAULT_RECON_WEIGHTS.malformed_enum_probe,
    unknown_api_404: overrides?.unknown_api_404 ?? DEFAULT_RECON_WEIGHTS.unknown_api_404,
  };
}

function normalizePathList(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of paths) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const norm = normalizePathname(trimmed);
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

function pathMatchesAny(normalizedPathname: string, targets: readonly string[]): string | null {
  for (const target of targets) {
    if (normalizedPathname === target || normalizedPathname.startsWith(`${target}/`)) {
      return target;
    }
  }
  return null;
}

function computeActionForScore(
  score: number,
  throttleThreshold: number,
  suspendThreshold: number,
): ReconAction {
  if (score >= suspendThreshold) return "suspend";
  if (score >= throttleThreshold) return "throttle";
  return "allow";
}

function toPublicActorSummary(state: ReconActorState): ReconPublicActorSummary {
  const kinds: ReconSignalKind[] = [];
  const seen = new Set<ReconSignalKind>();
  for (let i = state.signals.length - 1; i >= 0; i -= 1) {
    const k = state.signals[i].kind;
    if (!seen.has(k)) {
      seen.add(k);
      kinds.push(k);
    }
  }
  return {
    actorId: state.actorId,
    score: state.score,
    suspended: state.suspended,
    ...(state.suspendedAtMs !== undefined ? { suspendedAtMs: state.suspendedAtMs } : {}),
    ...(state.incidentId ? { incidentId: state.incidentId } : {}),
    ...(state.suspendReason ? { suspendReason: state.suspendReason } : {}),
    windowExpiresAtMs: state.windowExpiresAtMs,
    lastSeenAtMs: state.lastSeenAtMs,
    recentSignals: kinds,
  };
}

function sortActorsByRisk(actors: ReconActorState[]): ReconActorState[] {
  return [...actors].sort((a, b) => {
    if (a.suspended !== b.suspended) return a.suspended ? -1 : 1;
    if (b.score !== a.score) return b.score - a.score;
    return b.lastSeenAtMs - a.lastSeenAtMs;
  });
}

// ---------------------------------------------------------------------------
// 1. Portable Risk Store Adapters (Zero Runtime Dependencies)
// ---------------------------------------------------------------------------

export interface MemoryReconRiskStoreOptions {
  now?: () => number;
  maxAuditEvents?: number;
}

export class MemoryReconRiskStore implements ReconRiskStore {
  private readonly actors = new Map<string, { state: ReconActorState; expiresAtMs: number }>();
  private readonly auditEvents: ReconAuditEvent[] = [];
  private runtimeConfig: ReconRuntimeConfigPatch | null = null;
  private readonly now: () => number;
  private readonly defaultMaxAuditEvents: number;

  constructor(options: MemoryReconRiskStoreOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.defaultMaxAuditEvents = options.maxAuditEvents ?? DEFAULT_MAX_AUDIT_EVENTS;
  }

  private pruneExpired(): void {
    const current = this.now();
    for (const [key, entry] of this.actors.entries()) {
      if (current >= entry.expiresAtMs) {
        this.actors.delete(key);
      }
    }
  }

  async getActor(actorId: string): Promise<ReconActorState | null> {
    const entry = this.actors.get(actorId);
    if (!entry) return null;
    if (this.now() >= entry.expiresAtMs) {
      this.actors.delete(actorId);
      return null;
    }
    return structuredClone(entry.state);
  }

  async setActor(actorId: string, state: ReconActorState, ttlSec: number): Promise<void> {
    const ttlMs = Math.max(1, Math.ceil(ttlSec)) * 1000;
    this.actors.set(actorId, {
      state: structuredClone(state),
      expiresAtMs: this.now() + ttlMs,
    });
  }

  async deleteActor(actorId: string): Promise<void> {
    this.actors.delete(actorId);
  }

  async listActors(limit = 50): Promise<ReconActorState[]> {
    this.pruneExpired();
    const list: ReconActorState[] = [];
    for (const entry of this.actors.values()) {
      list.push(structuredClone(entry.state));
    }
    return sortActorsByRisk(list).slice(0, Math.max(1, limit));
  }

  async appendAuditEvent(
    event: ReconAuditEvent,
    maxEvents = this.defaultMaxAuditEvents,
  ): Promise<void> {
    this.auditEvents.unshift(structuredClone(event));
    const cap = Math.max(1, maxEvents);
    if (this.auditEvents.length > cap) {
      this.auditEvents.length = cap;
    }
  }

  async listAuditEvents(limit = 50): Promise<ReconAuditEvent[]> {
    return this.auditEvents.slice(0, Math.max(1, limit)).map((e) => structuredClone(e));
  }

  async getRuntimeConfig(): Promise<ReconRuntimeConfigPatch | null> {
    return this.runtimeConfig ? structuredClone(this.runtimeConfig) : null;
  }

  async setRuntimeConfig(patch: ReconRuntimeConfigPatch): Promise<void> {
    this.runtimeConfig = structuredClone(patch);
  }
}

export interface CloudflareKvNamespaceLike {
  get(key: string, type?: "text" | "json"): Promise<unknown>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
  list?(options?: { prefix?: string; limit?: number }): Promise<{ keys: Array<{ name: string }> }>;
}

export interface KvReconRiskStoreOptions {
  prefix?: string;
  maxAuditEvents?: number;
  maxIndexedActors?: number;
}

export class KvReconRiskStore implements ReconRiskStore {
  private readonly kv: CloudflareKvNamespaceLike;
  private readonly prefix: string;
  private readonly defaultMaxAuditEvents: number;
  private readonly maxIndexedActors: number;

  constructor(kv: CloudflareKvNamespaceLike, options: KvReconRiskStoreOptions = {}) {
    this.kv = kv;
    this.prefix = options.prefix ?? "recon_guard:";
    this.defaultMaxAuditEvents = options.maxAuditEvents ?? DEFAULT_MAX_AUDIT_EVENTS;
    this.maxIndexedActors = options.maxIndexedActors ?? 200;
  }

  private actorKey(actorId: string): string {
    return `${this.prefix}actor:${actorId}`;
  }

  private indexKey(): string {
    return `${this.prefix}index`;
  }

  private auditKey(): string {
    return `${this.prefix}audit`;
  }

  private configKey(): string {
    return `${this.prefix}config`;
  }

  private async readJson<T>(key: string): Promise<T | null> {
    const raw = await this.kv.get(key);
    if (raw === null || raw === undefined) return null;
    if (typeof raw === "string") {
      try {
        return JSON.parse(raw) as T;
      } catch {
        return null;
      }
    }
    return raw as T;
  }

  private async readActorIndex(): Promise<string[]> {
    const list = await this.readJson<string[]>(this.indexKey());
    if (Array.isArray(list)) {
      return list.filter((id): id is string => typeof id === "string" && id.length > 0);
    }
    return [];
  }

  private async writeActorIndex(ids: string[]): Promise<void> {
    await this.kv.put(this.indexKey(), JSON.stringify(ids.slice(0, this.maxIndexedActors)));
  }

  async getActor(actorId: string): Promise<ReconActorState | null> {
    return this.readJson<ReconActorState>(this.actorKey(actorId));
  }

  async setActor(actorId: string, state: ReconActorState, ttlSec: number): Promise<void> {
    // Cloudflare KV enforces a minimum expirationTtl of 60 seconds.
    const expirationTtl = Math.max(60, Math.ceil(ttlSec));
    await this.kv.put(this.actorKey(actorId), JSON.stringify(state), { expirationTtl });
    const ids = await this.readActorIndex();
    const filtered = ids.filter((id) => id !== actorId);
    filtered.unshift(actorId);
    await this.writeActorIndex(filtered);
  }

  async deleteActor(actorId: string): Promise<void> {
    await this.kv.delete(this.actorKey(actorId));
    const ids = await this.readActorIndex();
    const next = ids.filter((id) => id !== actorId);
    if (next.length !== ids.length) {
      await this.writeActorIndex(next);
    }
  }

  async listActors(limit = 50): Promise<ReconActorState[]> {
    let ids = await this.readActorIndex();
    if (ids.length === 0 && typeof this.kv.list === "function") {
      const prefix = `${this.prefix}actor:`;
      const listed = await this.kv.list({ prefix, limit: this.maxIndexedActors });
      ids = listed.keys.map((k) => k.name.slice(prefix.length)).filter(Boolean);
    }
    const found: ReconActorState[] = [];
    const aliveIds: string[] = [];
    for (const id of ids) {
      const state = await this.getActor(id);
      if (state) {
        found.push(state);
        aliveIds.push(id);
      }
    }
    if (aliveIds.length !== ids.length) {
      await this.writeActorIndex(aliveIds);
    }
    return sortActorsByRisk(found).slice(0, Math.max(1, limit));
  }

  async appendAuditEvent(
    event: ReconAuditEvent,
    maxEvents = this.defaultMaxAuditEvents,
  ): Promise<void> {
    const existing = (await this.readJson<ReconAuditEvent[]>(this.auditKey())) ?? [];
    const next = [event, ...(Array.isArray(existing) ? existing : [])].slice(
      0,
      Math.max(1, maxEvents),
    );
    await this.kv.put(this.auditKey(), JSON.stringify(next));
  }

  async listAuditEvents(limit = 50): Promise<ReconAuditEvent[]> {
    const existing = await this.readJson<ReconAuditEvent[]>(this.auditKey());
    if (!Array.isArray(existing)) return [];
    return existing.slice(0, Math.max(1, limit));
  }

  async getRuntimeConfig(): Promise<ReconRuntimeConfigPatch | null> {
    return this.readJson<ReconRuntimeConfigPatch>(this.configKey());
  }

  async setRuntimeConfig(patch: ReconRuntimeConfigPatch): Promise<void> {
    await this.kv.put(this.configKey(), JSON.stringify(patch));
  }
}

export interface UpstashRedisReconRiskStoreOptions {
  url: string;
  token: string;
  prefix?: string;
  maxAuditEvents?: number;
  fetchImpl?: typeof fetch;
}

interface UpstashPipelineEntry {
  result?: unknown;
  error?: string;
}

export class UpstashRedisReconRiskStore implements ReconRiskStore {
  private readonly pipelineUrl: string;
  private readonly token: string;
  private readonly prefix: string;
  private readonly defaultMaxAuditEvents: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: UpstashRedisReconRiskStoreOptions) {
    const base = options.url.trim().replace(/\/+$/, "");
    if (!base) throw new Error("UpstashRedisReconRiskStore requires a non-empty url.");
    if (!options.token.trim()) {
      throw new Error("UpstashRedisReconRiskStore requires a non-empty token.");
    }
    this.pipelineUrl = `${base}/pipeline`;
    this.token = options.token.trim();
    this.prefix = options.prefix ?? "recon_guard:";
    this.defaultMaxAuditEvents = options.maxAuditEvents ?? DEFAULT_MAX_AUDIT_EVENTS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private actorKey(actorId: string): string {
    return `${this.prefix}actor:${actorId}`;
  }

  private indexKey(): string {
    return `${this.prefix}actors_zset`;
  }

  private auditKey(): string {
    return `${this.prefix}audit_list`;
  }

  private configKey(): string {
    return `${this.prefix}config`;
  }

  private async pipeline(commands: Array<Array<string | number>>): Promise<unknown[]> {
    const response = await this.fetchImpl(this.pipelineUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(commands),
    });
    if (!response.ok) {
      throw new Error(`Upstash Redis pipeline failed with HTTP ${response.status}.`);
    }
    const entries = (await response.json()) as UpstashPipelineEntry[];
    if (!Array.isArray(entries)) {
      throw new Error("Upstash Redis pipeline returned an unexpected response.");
    }
    return entries.map((entry) => {
      if (entry && typeof entry.error === "string" && entry.error) {
        throw new Error(`Upstash Redis command error: ${entry.error}`);
      }
      return entry?.result ?? null;
    });
  }

  private parseJson<T>(raw: unknown): T | null {
    if (typeof raw !== "string" || !raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async getActor(actorId: string): Promise<ReconActorState | null> {
    const [raw] = await this.pipeline([["GET", this.actorKey(actorId)]]);
    return this.parseJson<ReconActorState>(raw);
  }

  async setActor(actorId: string, state: ReconActorState, ttlSec: number): Promise<void> {
    const ex = Math.max(1, Math.ceil(ttlSec));
    const rankScore = (state.suspended ? 1_000_000 : 0) + state.score;
    await this.pipeline([
      ["SET", this.actorKey(actorId), JSON.stringify(state), "EX", ex],
      ["ZADD", this.indexKey(), rankScore, actorId],
    ]);
  }

  async deleteActor(actorId: string): Promise<void> {
    await this.pipeline([
      ["DEL", this.actorKey(actorId)],
      ["ZREM", this.indexKey(), actorId],
    ]);
  }

  async listActors(limit = 50): Promise<ReconActorState[]> {
    const cap = Math.max(1, limit);
    const [members] = await this.pipeline([["ZREVRANGE", this.indexKey(), 0, cap - 1]]);
    if (!Array.isArray(members) || members.length === 0) return [];

    const actorIds = members.filter((m): m is string => typeof m === "string" && m.length > 0);
    if (actorIds.length === 0) return [];

    const [values] = await this.pipeline([["MGET", ...actorIds.map((id) => this.actorKey(id))]]);
    const list = Array.isArray(values) ? values : [];
    const found: ReconActorState[] = [];
    const staleIds: string[] = [];

    for (let i = 0; i < actorIds.length; i += 1) {
      const parsed = this.parseJson<ReconActorState>(list[i]);
      if (parsed) {
        found.push(parsed);
      } else {
        staleIds.push(actorIds[i]);
      }
    }

    if (staleIds.length > 0) {
      await this.pipeline(staleIds.map((id) => ["ZREM", this.indexKey(), id]));
    }
    return sortActorsByRisk(found).slice(0, cap);
  }

  async appendAuditEvent(
    event: ReconAuditEvent,
    maxEvents = this.defaultMaxAuditEvents,
  ): Promise<void> {
    const cap = Math.max(1, maxEvents);
    await this.pipeline([
      ["LPUSH", this.auditKey(), JSON.stringify(event)],
      ["LTRIM", this.auditKey(), 0, cap - 1],
    ]);
  }

  async listAuditEvents(limit = 50): Promise<ReconAuditEvent[]> {
    const cap = Math.max(1, limit);
    const [rawList] = await this.pipeline([["LRANGE", this.auditKey(), 0, cap - 1]]);
    if (!Array.isArray(rawList)) return [];
    const out: ReconAuditEvent[] = [];
    for (const item of rawList) {
      const parsed = this.parseJson<ReconAuditEvent>(item);
      if (parsed) out.push(parsed);
    }
    return out;
  }

  async getRuntimeConfig(): Promise<ReconRuntimeConfigPatch | null> {
    const [raw] = await this.pipeline([["GET", this.configKey()]]);
    return this.parseJson<ReconRuntimeConfigPatch>(raw);
  }

  async setRuntimeConfig(patch: ReconRuntimeConfigPatch): Promise<void> {
    await this.pipeline([["SET", this.configKey(), JSON.stringify(patch)]]);
  }
}

// ---------------------------------------------------------------------------
// 2. Zero-False-Positive Detectors
// ---------------------------------------------------------------------------

function isKnownReconSignalKind(value: unknown): value is ReconSignalKind {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(DEFAULT_RECON_WEIGHTS, value)
  );
}

export function evaluateReconSignals(
  input: ReconEvaluationInput,
  options: ReconDetectorOptions = {},
): ReconEvaluationResult {
  const weights = resolveWeights(options.weights);
  const honeypotPaths = normalizePathList(options.honeypotPaths ?? DEFAULT_HONEYPOT_PATHS);
  const graphqlPaths = normalizePathList(options.graphqlPaths ?? DEFAULT_GRAPHQL_PATHS);
  const allowedOps = options.allowedOperations
    ? new Set(
        Array.from(options.allowedOperations)
          .map((s) => s.trim())
          .filter(Boolean),
      )
    : null;

  const normalizedPathname = normalizePathname(input.pathname);
  const matched: ReconSignalMatch[] = [];
  const seenKinds = new Set<ReconSignalKind>();

  const pushSignal = (kind: ReconSignalKind, reason?: string, detail?: string): void => {
    if (!isKnownReconSignalKind(kind)) return;
    if (!Object.prototype.hasOwnProperty.call(weights, kind)) return;
    const weight = weights[kind];
    if (typeof weight !== "number" || !Number.isFinite(weight)) return;
    if (seenKinds.has(kind)) return;
    seenKinds.add(kind);
    matched.push({
      kind,
      weight,
      reason: sanitizeText(reason, 120) ?? defaultReasonForSignal(kind),
      ...(detail ? { detail: sanitizeText(detail, 96) } : {}),
    });
  };

  // 1) Honeypot decoy routes
  const hitTrap = pathMatchesAny(normalizedPathname, honeypotPaths);
  if (hitTrap) {
    pushSignal("honeypot_route", `Honeypot decoy route accessed (${hitTrap})`, hitTrap);
  }

  // 2) GraphQL introspection & persisted-query allowlist
  const pathIsGraphql =
    input.isGraphqlEndpoint === true || pathMatchesAny(normalizedPathname, graphqlPaths) !== null;
  const gqlOps = extractGraphqlOperations(input, pathIsGraphql);
  const isLocalhostBypassed = Boolean(options.allowLocalhost && isLocalHostname(input.hostname));

  if (gqlOps.length > 0 && !isLocalhostBypassed) {
    for (const op of gqlOps) {
      const stripped = typeof op.query === "string" ? stripGraphqlLiteralsAndComments(op.query) : "";
      if (stripped && INTROSPECTION_RE.test(stripped)) {
        pushSignal(
          "graphql_introspection",
          "GraphQL introspection (__schema / __type) detected",
          op.operationName ? `op:${op.operationName}` : undefined,
        );
        continue;
      }

      if (allowedOps && allowedOps.size > 0 && (pathIsGraphql || stripped.length > 0)) {
        const opName = resolveOperationName(op, stripped);
        if (!opName || !allowedOps.has(opName)) {
          pushSignal(
            "unknown_graphql_operation",
            opName
              ? `GraphQL operation "${opName}" is not in allowedOperations`
              : "Anonymous GraphQL operation blocked by persisted-query allowlist",
            opName ?? "anonymous",
          );
        }
      }
    }
  }

  // 3) Explicit REST / Next.js / Better Auth signals
  for (const rawSig of input.explicitSignals ?? []) {
    if (typeof rawSig === "string") {
      pushSignal(rawSig);
    } else if (rawSig && typeof rawSig === "object") {
      pushSignal(rawSig.kind, rawSig.reason, rawSig.detail);
    }
  }

  let scoreDelta = 0;
  for (const sig of matched) {
    scoreDelta += sig.weight;
  }

  return {
    matchedSignals: matched,
    scoreDelta,
    normalizedPathname,
    isLocalhostBypassed,
  };
}

// ---------------------------------------------------------------------------
// 3. Graduated Circuit Breaker (createReconGuard & recordReconSignal)
// ---------------------------------------------------------------------------

function validateRuntimePatch(
  patch: ReconRuntimeConfigPatch,
  current: ReconActiveConfig,
): ReconRuntimeConfigPatch {
  const next: ReconRuntimeConfigPatch = {};

  if (patch.mode !== undefined) {
    if (patch.mode !== "enforce" && patch.mode !== "monitor") {
      throw new Error('mode must be "enforce" or "monitor".');
    }
    next.mode = patch.mode;
  }

  if (patch.windowSec !== undefined) {
    if (!Number.isInteger(patch.windowSec) || patch.windowSec < 10 || patch.windowSec > 86_400) {
      throw new Error("windowSec must be an integer between 10 and 86400.");
    }
    next.windowSec = patch.windowSec;
  }

  if (patch.throttleThreshold !== undefined) {
    if (!Number.isInteger(patch.throttleThreshold) || patch.throttleThreshold < 1) {
      throw new Error("throttleThreshold must be a positive integer.");
    }
    next.throttleThreshold = patch.throttleThreshold;
  }

  if (patch.suspendThreshold !== undefined) {
    if (!Number.isInteger(patch.suspendThreshold) || patch.suspendThreshold < 1) {
      throw new Error("suspendThreshold must be a positive integer.");
    }
    next.suspendThreshold = patch.suspendThreshold;
  }

  const effectiveThrottle = next.throttleThreshold ?? current.throttleThreshold;
  const effectiveSuspend = next.suspendThreshold ?? current.suspendThreshold;
  if (effectiveSuspend < effectiveThrottle) {
    throw new Error("suspendThreshold must be greater than or equal to throttleThreshold.");
  }

  if (patch.honeypotPaths !== undefined) {
    if (!Array.isArray(patch.honeypotPaths)) {
      throw new Error("honeypotPaths must be an array of path strings.");
    }
    for (const raw of patch.honeypotPaths) {
      if (typeof raw !== "string" || !raw.trim().startsWith("/")) {
        throw new Error(`Invalid honeypot path "${String(raw)}": must start with "/".`);
      }
    }
    next.honeypotPaths = normalizePathList(patch.honeypotPaths);
  }

  if (patch.allowLocalhost !== undefined) {
    if (typeof patch.allowLocalhost !== "boolean") {
      throw new Error("allowLocalhost must be a boolean.");
    }
    next.allowLocalhost = patch.allowLocalhost;
  }

  return next;
}

export function createReconGuard(options: ReconGuardOptions = {}): ReconGuard {
  const now = options.now ?? (() => Date.now());
  const store: ReconRiskStore = options.store ?? new MemoryReconRiskStore({ now });
  const weights = resolveWeights(options.weights);
  const graphqlPaths = normalizePathList(options.graphqlPaths ?? DEFAULT_GRAPHQL_PATHS);
  const allowedOperations = options.allowedOperations
    ? new Set(
        Array.from(options.allowedOperations)
          .map((s) => s.trim())
          .filter(Boolean),
      )
    : undefined;
  const suspendTtlSec = Math.max(60, Math.floor(options.suspendTtlSec ?? DEFAULT_SUSPEND_TTL_SEC));
  const appealUrl = options.appealUrl?.trim() || "/support/appeal";
  const suspendedMessage =
    options.suspendedMessage?.trim() ||
    "Account temporarily suspended after automated security probing. Submit an appeal with your incident ID to restore access.";
  const throttledMessage =
    options.throttledMessage?.trim() ||
    "Too many suspicious API requests detected. Wait for the cooldown window before retrying.";
  const maxAuditEvents = Math.max(10, options.maxAuditEvents ?? DEFAULT_MAX_AUDIT_EVENTS);
  const maxBodyBytes = Math.max(1024, options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES);
  const generateIncidentId = options.generateIncidentId ?? (() => createId("inc", now()));

  const baseConfig: ReconActiveConfig = {
    mode: options.mode ?? "enforce",
    windowSec: Math.max(10, Math.floor(options.windowSec ?? DEFAULT_WINDOW_SEC)),
    suspendTtlSec,
    throttleThreshold: Math.max(
      1,
      Math.floor(options.throttleThreshold ?? DEFAULT_THROTTLE_THRESHOLD),
    ),
    suspendThreshold: Math.max(
      1,
      Math.floor(options.suspendThreshold ?? DEFAULT_SUSPEND_THRESHOLD),
    ),
    allowLocalhost: Boolean(options.allowLocalhost),
    honeypotPaths: normalizePathList(options.honeypotPaths ?? DEFAULT_HONEYPOT_PATHS),
    graphqlPaths,
    weights,
    allowedOperationsCount: allowedOperations?.size ?? 0,
  };

  if (baseConfig.suspendThreshold < baseConfig.throttleThreshold) {
    throw new Error("suspendThreshold must be greater than or equal to throttleThreshold.");
  }

  let localPatch: ReconRuntimeConfigPatch = {};

  async function resolveActiveConfig(): Promise<ReconActiveConfig> {
    let persisted: ReconRuntimeConfigPatch | null = null;
    if (typeof store.getRuntimeConfig === "function") {
      try {
        persisted = await store.getRuntimeConfig();
      } catch {
        persisted = null;
      }
    }
    const merged: ReconRuntimeConfigPatch = { ...localPatch, ...(persisted ?? {}) };
    return {
      ...baseConfig,
      mode: merged.mode ?? baseConfig.mode,
      windowSec: merged.windowSec ?? baseConfig.windowSec,
      throttleThreshold: merged.throttleThreshold ?? baseConfig.throttleThreshold,
      suspendThreshold: merged.suspendThreshold ?? baseConfig.suspendThreshold,
      honeypotPaths: merged.honeypotPaths ?? baseConfig.honeypotPaths,
      allowLocalhost: merged.allowLocalhost ?? baseConfig.allowLocalhost,
    };
  }

  async function safeAppendAudit(event: ReconAuditEvent): Promise<void> {
    if (typeof store.appendAuditEvent !== "function") return;
    try {
      await store.appendAuditEvent(event, maxAuditEvents);
    } catch {
      // Never allow audit logging failures to bypass security enforcement.
    }
  }

  async function safeInvokeAlert(context: ReconAlertContext): Promise<void> {
    if (!options.onAlert) return;
    try {
      await options.onAlert(context);
    } catch (error) {
      options.onHookError?.("onAlert", error);
    }
  }

  async function safeInvokeSuspend(context: ReconSuspendContext): Promise<void> {
    if (!options.onSuspend) return;
    try {
      await options.onSuspend(context);
    } catch (error) {
      options.onHookError?.("onSuspend", error);
    }
  }

  function buildBlockResponse(decision: ReconDecision): Response | undefined {
    if (decision.action === "allow") return undefined;

    if (decision.action === "throttle") {
      const retryAfterSec = Math.max(1, Math.ceil((decision.windowExpiresAtMs - now()) / 1000));
      return makeNoStoreJson(
        {
          ok: false,
          code: "RECON_RATE_LIMITED",
          message: throttledMessage,
          retryAfterSec,
          score: decision.score,
        },
        429,
        { "Retry-After": String(retryAfterSec) },
      );
    }

    return makeNoStoreJson(
      {
        ok: false,
        code: "ACCOUNT_TEMPORARILY_SUSPENDED",
        incidentId: decision.incidentId ?? generateIncidentId(),
        appealUrl,
        message: suspendedMessage,
      },
      403,
    );
  }

  async function evaluateInput(
    actorId: string,
    input: ReconEvaluationInput,
  ): Promise<ReconDecision> {
    const cleanActorId = actorId.trim();
    if (!cleanActorId) {
      throw new Error("actorId must be a non-empty string.");
    }

    const config = await resolveActiveConfig();
    const currentMs = now();
    const windowMs = config.windowSec * 1000;
    const existing = await store.getActor(cleanActorId);

    // Already suspended in enforce mode -> fail closed immediately.
    if (existing?.suspended && config.mode === "enforce") {
      return {
        actorId: cleanActorId,
        mode: config.mode,
        action: "suspend",
        wouldAction: "suspend",
        enforced: true,
        score: existing.score,
        scoreDelta: 0,
        matchedSignals: [],
        windowExpiresAtMs: existing.windowExpiresAtMs,
        incidentId: existing.incidentId,
        alreadySuspended: true,
      };
    }

    const evaluation = evaluateReconSignals(input, {
      allowLocalhost: config.allowLocalhost,
      honeypotPaths: config.honeypotPaths,
      graphqlPaths: config.graphqlPaths,
      allowedOperations,
      weights: config.weights,
    });

    const wasSuspended = Boolean(existing?.suspended);
    const activeWindow =
      existing && (wasSuspended || currentMs < existing.windowExpiresAtMs) ? existing : null;

    if (evaluation.scoreDelta === 0) {
      const currentScore = activeWindow?.score ?? 0;
      const wouldAction: ReconAction = wasSuspended
        ? "suspend"
        : computeActionForScore(currentScore, config.throttleThreshold, config.suspendThreshold);
      const effectiveAction: ReconAction = config.mode === "enforce" ? wouldAction : "allow";
      return {
        actorId: cleanActorId,
        mode: config.mode,
        action: effectiveAction,
        wouldAction,
        enforced: effectiveAction !== "allow",
        score: currentScore,
        scoreDelta: 0,
        matchedSignals: [],
        windowExpiresAtMs: activeWindow?.windowExpiresAtMs ?? currentMs + windowMs,
        ...(existing?.incidentId ? { incidentId: existing.incidentId } : {}),
        ...(wasSuspended ? { alreadySuspended: true } : {}),
      };
    }

    const nextScore = (activeWindow?.score ?? 0) + evaluation.scoreDelta;
    const wouldAction: ReconAction = wasSuspended
      ? "suspend"
      : computeActionForScore(nextScore, config.throttleThreshold, config.suspendThreshold);
    const effectiveAction: ReconAction = config.mode === "enforce" ? wouldAction : "allow";
    const shouldAlert = nextScore >= config.throttleThreshold && !activeWindow?.alertedInWindow;
    const shouldSuspend = effectiveAction === "suspend";
    const nextSuspended = wasSuspended || shouldSuspend;
    const incidentId = existing?.incidentId ?? (shouldSuspend ? generateIncidentId() : undefined);
    const suspendedAtMs = existing?.suspendedAtMs ?? (shouldSuspend ? currentMs : undefined);
    const suspendReason =
      existing?.suspendReason ??
      (shouldSuspend ? evaluation.matchedSignals.map((s) => s.kind).join(", ") : undefined);

    const newSignals: ReconRecordedSignal[] = evaluation.matchedSignals.map((sig) => ({
      kind: sig.kind,
      weight: sig.weight,
      atMs: currentMs,
      reason: sig.reason,
      ...(sig.detail ? { detail: sig.detail } : {}),
    }));

    const nextState: ReconActorState = {
      actorId: cleanActorId,
      score: nextScore,
      windowStartMs: activeWindow?.windowStartMs ?? currentMs,
      windowExpiresAtMs: currentMs + windowMs,
      signals: [...(activeWindow?.signals ?? []), ...newSignals].slice(-25),
      alertedInWindow: Boolean(activeWindow?.alertedInWindow || shouldAlert),
      suspended: nextSuspended,
      ...(suspendedAtMs !== undefined ? { suspendedAtMs } : {}),
      ...(incidentId ? { incidentId } : {}),
      ...(suspendReason ? { suspendReason } : {}),
      lastSeenAtMs: currentMs,
    };

    const ttlSec = nextSuspended
      ? Math.max(config.windowSec, config.suspendTtlSec)
      : config.windowSec;
    await store.setActor(cleanActorId, nextState, ttlSec);

    const decision: ReconDecision = {
      actorId: cleanActorId,
      mode: config.mode,
      action: effectiveAction,
      wouldAction,
      enforced: effectiveAction !== "allow",
      score: nextScore,
      scoreDelta: evaluation.scoreDelta,
      matchedSignals: evaluation.matchedSignals,
      windowExpiresAtMs: nextState.windowExpiresAtMs,
      ...(incidentId ? { incidentId } : {}),
      ...(wasSuspended ? { alreadySuspended: true } : {}),
    };

    const auditType: ReconAuditEventType = shouldSuspend
      ? "suspend"
      : effectiveAction === "throttle"
        ? "throttle"
        : shouldAlert
          ? "alert"
          : "signal";

    await safeAppendAudit({
      id: createId("evt", currentMs),
      atMs: currentMs,
      actorId: cleanActorId,
      type: auditType,
      mode: config.mode,
      action: effectiveAction,
      wouldAction,
      score: nextScore,
      signals: evaluation.matchedSignals.map((s) => s.kind),
      ...(incidentId ? { incidentId } : {}),
      pathname: evaluation.normalizedPathname,
      reason: evaluation.matchedSignals[0]?.reason,
    });

    if (shouldAlert) {
      await safeInvokeAlert({
        actorId: cleanActorId,
        decision,
        pathname: evaluation.normalizedPathname,
      });
    }

    if (shouldSuspend && !wasSuspended && incidentId) {
      await safeInvokeSuspend({
        actorId: cleanActorId,
        incidentId,
        decision,
        pathname: evaluation.normalizedPathname,
        appealUrl,
      });
    }

    return decision;
  }

  async function guardRequest(
    request: Request,
    ctx: ReconGuardRequestContext,
  ): Promise<ReconGuardRequestResult> {
    let parsedUrl: URL | null = null;
    try {
      parsedUrl = new URL(request.url);
    } catch {
      parsedUrl = null;
    }

    const pathname = ctx.pathname ?? parsedUrl?.pathname ?? "/";
    const hostname = ctx.hostname ?? parsedUrl?.hostname;
    const method = (request.method || "GET").toUpperCase();

    let bodyText = ctx.bodyText;
    if (bodyText === undefined && (method === "POST" || method === "PUT" || method === "PATCH")) {
      const declaredLen = Number.parseInt(request.headers.get("content-length") ?? "", 10);
      if (!Number.isFinite(declaredLen) || declaredLen <= maxBodyBytes) {
        try {
          const text = await request.clone().text();
          if (new TextEncoder().encode(text).byteLength <= maxBodyBytes) {
            bodyText = text;
          }
        } catch {
          bodyText = undefined;
        }
      }
    }

    const decision = await evaluateInput(ctx.actorId, {
      pathname,
      method,
      hostname,
      query: parsedUrl?.searchParams,
      body: bodyText,
      graphqlOperationName: ctx.graphqlOperationName,
      graphqlQuery: ctx.graphqlQuery,
      isGraphqlEndpoint: ctx.isGraphqlEndpoint,
      explicitSignals: ctx.explicitSignals,
    });

    return {
      decision,
      response: buildBlockResponse(decision),
    };
  }

  async function recordSignal(
    actorId: string,
    kind: ReconSignalKind,
    meta: { pathname?: string; reason?: string; detail?: string } = {},
  ): Promise<ReconDecision> {
    return evaluateInput(actorId, {
      pathname: meta.pathname ?? "/",
      explicitSignals: [{ kind, reason: meta.reason, detail: meta.detail }],
    });
  }

  async function simulate(input: ReconEvaluationInput): Promise<ReconSimulationResult> {
    const config = await resolveActiveConfig();
    const evaluation = evaluateReconSignals(input, {
      allowLocalhost: config.allowLocalhost,
      honeypotPaths: config.honeypotPaths,
      graphqlPaths: config.graphqlPaths,
      allowedOperations,
      weights: config.weights,
    });
    const verdict = computeActionForScore(
      evaluation.scoreDelta,
      config.throttleThreshold,
      config.suspendThreshold,
    );
    return {
      ok: true,
      dryRun: true,
      matchedSignals: evaluation.matchedSignals,
      scoreDelta: evaluation.scoreDelta,
      verdict,
      effectiveAction: config.mode === "enforce" ? verdict : "allow",
      mode: config.mode,
      normalizedPathname: evaluation.normalizedPathname,
    };
  }

  async function unsuspend(
    actorId: string,
    meta: { reason?: string; adminId?: string } = {},
  ): Promise<ReconUnsuspendResult> {
    const cleanActorId = actorId.trim();
    if (!cleanActorId) {
      throw new Error("actorId must be a non-empty string.");
    }
    const existing = await store.getActor(cleanActorId);
    const config = await resolveActiveConfig();
    await store.deleteActor(cleanActorId);
    const reason = sanitizeText(meta.reason, 160) ?? "manual admin unsuspend";
    const currentMs = now();

    await safeAppendAudit({
      id: createId("evt", currentMs),
      atMs: currentMs,
      actorId: cleanActorId,
      type: "unsuspend",
      mode: config.mode,
      action: "allow",
      score: 0,
      ...(existing?.incidentId ? { incidentId: existing.incidentId } : {}),
      reason: meta.adminId ? `${reason} (by ${sanitizeText(meta.adminId, 48)})` : reason,
    });

    return {
      ok: true,
      actorId: cleanActorId,
      cleared: Boolean(existing),
      ...(existing?.incidentId ? { previousIncidentId: existing.incidentId } : {}),
      reason,
    };
  }

  async function updateConfig(
    patch: ReconRuntimeConfigPatch,
    adminId?: string,
  ): Promise<ReconActiveConfig> {
    const persisted =
      typeof store.getRuntimeConfig === "function"
        ? await store.getRuntimeConfig()
        : null;
    const current = await resolveActiveConfig();
    const validated = validateRuntimePatch(patch, current);
    const mergedPatch: ReconRuntimeConfigPatch = {
      ...localPatch,
      ...(persisted ?? {}),
      ...validated,
    };
    if (typeof store.setRuntimeConfig === "function") {
      await store.setRuntimeConfig(mergedPatch);
    }
    localPatch = mergedPatch;
    const verified = await resolveActiveConfig();
    const currentMs = now();
    await safeAppendAudit({
      id: createId("evt", currentMs),
      atMs: currentMs,
      actorId: sanitizeText(adminId, 48) ?? "admin",
      type: "config_update",
      mode: verified.mode,
      reason: `mode=${verified.mode} throttle=${verified.throttleThreshold} suspend=${verified.suspendThreshold} traps=${verified.honeypotPaths.length}`,
    });
    return verified;
  }

  async function getStatus(
    statusOptions: { limit?: number } = {},
  ): Promise<ReconGuardStatusSnapshot> {
    const limit = Math.max(1, Math.min(200, statusOptions.limit ?? 50));
    const [config, actors, events] = await Promise.all([
      resolveActiveConfig(),
      typeof store.listActors === "function" ? store.listActors(limit) : Promise.resolve([]),
      typeof store.listAuditEvents === "function"
        ? store.listAuditEvents(limit)
        : Promise.resolve([]),
    ]);

    const sorted = sortActorsByRisk(actors);
    const suspendedActors = sorted.filter((a) => a.suspended).map(toPublicActorSummary);
    const topRiskActors = sorted.slice(0, limit).map(toPublicActorSummary);

    return {
      ok: true,
      generatedAtMs: now(),
      config,
      summary: {
        suspendedCount: suspendedActors.length,
        elevatedRiskCount: sorted.filter((a) => a.score >= config.throttleThreshold).length,
        auditEventCount: events.length,
      },
      suspendedActors,
      topRiskActors,
      recentEvents: events,
    };
  }

  return {
    guardRequest,
    recordSignal,
    recordReconSignal: recordSignal,
    evaluateInput,
    simulate,
    unsuspend,
    getActor: (actorId: string) => store.getActor(actorId),
    getConfig: resolveActiveConfig,
    updateConfig,
    getStatus,
    buildBlockResponse,
  };
}

/**
 * Convenience helper for REST / Next.js / Better Auth handlers to explicitly report
 * `unknown_api_404`, `malformed_enum_probe`, `cross_tenant_idor`, or other recon signals.
 */
export async function recordReconSignal(
  guard: Pick<ReconGuard, "recordSignal">,
  actorId: string,
  kind: ReconSignalKind,
  options?: { pathname?: string; reason?: string; detail?: string },
): Promise<ReconDecision> {
  return guard.recordSignal(actorId, kind, options);
}

// ---------------------------------------------------------------------------
// 4. Apollo Server v4 Plugin Hook (Zero Apollo Runtime Dependency)
// ---------------------------------------------------------------------------

export interface ApolloGraphQLErrorLike {
  message?: string;
  extensions?: Record<string, unknown>;
}

export interface ApolloRequestContextLike {
  contextValue?: Record<string, unknown>;
  request?: {
    operationName?: string | null;
    query?: string;
    http?: {
      headers?: { get(name: string): string | null | undefined };
    };
  };
  errors?: readonly ApolloGraphQLErrorLike[];
  response?: {
    http?: {
      status?: number;
    };
  };
}

export interface ApolloReconPluginOptions {
  resolveActorId?: (requestContext: ApolloRequestContextLike) => string | null | undefined;
  resolveHostname?: (requestContext: ApolloRequestContextLike) => string | undefined;
  pathname?: string;
  badUserInputFilter?: (error: ApolloGraphQLErrorLike) => boolean;
  setHttpStatusOnBlock?: boolean;
  onDecision?: (decision: ReconDecision, requestContext: ApolloRequestContextLike) => void | Promise<void>;
}

export interface ApolloReconPlugin {
  requestDidStart(requestContext: ApolloRequestContextLike): Promise<{
    didEncounterErrors(ctx: ApolloRequestContextLike): Promise<void>;
  }>;
}

function defaultResolveApolloActorId(ctx: ApolloRequestContextLike): string | null {
  const cv = ctx.contextValue;
  if (cv) {
    if (typeof cv.actorId === "string" && cv.actorId.trim()) return cv.actorId.trim();
    if (typeof cv.userId === "string" && cv.userId.trim()) return cv.userId.trim();
    const user = cv.user as Record<string, unknown> | undefined;
    if (user && typeof user.id === "string" && user.id.trim()) return user.id.trim();
    const session = cv.session as Record<string, unknown> | undefined;
    if (session && typeof session.userId === "string" && session.userId.trim()) {
      return session.userId.trim();
    }
  }
  const headerActor = ctx.request?.http?.headers?.get("x-actor-id");
  return typeof headerActor === "string" && headerActor.trim() ? headerActor.trim() : null;
}

function defaultResolveApolloHostname(ctx: ApolloRequestContextLike): string | undefined {
  const host = ctx.request?.http?.headers?.get("host");
  if (!host) return undefined;
  return host.split(":")[0]?.trim().toLowerCase() || undefined;
}

export function createApolloReconPlugin(
  guard: Pick<ReconGuard, "evaluateInput" | "getConfig">,
  options: ApolloReconPluginOptions = {},
): ApolloReconPlugin {
  const resolveActorId = options.resolveActorId ?? defaultResolveApolloActorId;
  const resolveHostname = options.resolveHostname ?? defaultResolveApolloHostname;
  const pathname = options.pathname ?? "/graphql";
  const setHttpStatusOnBlock = options.setHttpStatusOnBlock ?? true;

  return {
    async requestDidStart() {
      return {
        async didEncounterErrors(ctx: ApolloRequestContextLike): Promise<void> {
          const errors = ctx.errors;
          if (!errors || errors.length === 0) return;

          const actorId = resolveActorId(ctx);
          if (!actorId) return;

          const hostname = resolveHostname(ctx);
          const config = await guard.getConfig();
          const localhostBypass = Boolean(config.allowLocalhost && isLocalHostname(hostname));

          const explicitSignals: ExplicitReconSignalInput[] = [];
          let hasIntrospection = false;
          let hasBadInput = false;

          for (const err of errors) {
            const code = typeof err.extensions?.code === "string" ? err.extensions.code : "";
            const message = typeof err.message === "string" ? err.message : "";

            if (
              !hasIntrospection &&
              !localhostBypass &&
              (code === "INTROSPECTION_DISABLED" ||
                /introspection is not allowed/i.test(message))
            ) {
              hasIntrospection = true;
              explicitSignals.push({
                kind: "graphql_introspection",
                reason: "Apollo INTROSPECTION_DISABLED error triggered",
                detail: code || "INTROSPECTION_DISABLED",
              });
              continue;
            }

            if (
              !hasBadInput &&
              code === "BAD_USER_INPUT" &&
              (options.badUserInputFilter ? options.badUserInputFilter(err) : true)
            ) {
              hasBadInput = true;
              explicitSignals.push({
                kind: "malformed_enum_probe",
                reason: "Apollo BAD_USER_INPUT validation error",
                detail: sanitizeText(message, 80),
              });
            }
          }

          if (explicitSignals.length === 0) return;

          const decision = await guard.evaluateInput(actorId, {
            pathname,
            hostname,
            isGraphqlEndpoint: true,
            explicitSignals,
          });

          if (setHttpStatusOnBlock && ctx.response?.http) {
            if (decision.action === "suspend") {
              ctx.response.http.status = 403;
            } else if (decision.action === "throttle") {
              ctx.response.http.status = 429;
            }
          }

          await options.onDecision?.(decision, ctx);
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// 5. Direct Human Maintainability & Admin UI Observability
// ---------------------------------------------------------------------------

export type ReconAdminAuthResult = boolean | { ok: boolean; adminId?: string };

export interface ReconAdminUnsuspendContext {
  actorId: string;
  reason: string;
  adminId?: string;
  previousIncidentId?: string;
}

export interface ReconGuardAdminHandlersOptions {
  guard: ReconGuard;
  authorizeAdmin: (request: Request) => ReconAdminAuthResult | Promise<ReconAdminAuthResult>;
  onUnsuspend?: (context: ReconAdminUnsuspendContext) => void | Promise<void>;
  maxBodyBytes?: number;
  uiTitle?: string;
}

export interface ReconGuardAdminHandlers {
  handle(request: Request): Promise<Response>;
  GET(request: Request): Promise<Response>;
  POST(request: Request): Promise<Response>;
  onRequest(context: { request: Request }): Promise<Response>;
}

async function parseAdminBody(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; response: Response }> {
  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return {
      ok: false,
      response: makeNoStoreJson(
        { ok: false, error: "invalid_body", message: "Unable to read request body." },
        400,
      ),
    };
  }
  const byteLength = new TextEncoder().encode(rawText).byteLength;
  if (byteLength === 0) {
    return {
      ok: false,
      response: makeNoStoreJson(
        { ok: false, error: "empty_body", message: "Request body is required." },
        400,
      ),
    };
  }
  if (byteLength > maxBytes) {
    return {
      ok: false,
      response: makeNoStoreJson(
        { ok: false, error: "payload_too_large", message: `Body exceeds ${maxBytes} bytes.` },
        413,
      ),
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      response: makeNoStoreJson(
        { ok: false, error: "invalid_json", message: "Request body must be valid JSON." },
        400,
      ),
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      response: makeNoStoreJson(
        { ok: false, error: "invalid_input", message: "Request body must be a JSON object." },
        400,
      ),
    };
  }
  return { ok: true, data: parsed as Record<string, unknown> };
}

function resolveRouteAction(url: URL, method: string): string {
  if (method === "GET") {
    const view = url.searchParams.get("view")?.trim().toLowerCase();
    if (view) return view;
    if (url.pathname.endsWith("/status")) return "status";
    if (url.pathname.endsWith("/ui") || url.pathname.endsWith("/html")) return "html";
    return "status";
  }
  const action = url.searchParams.get("action")?.trim().toLowerCase();
  if (action) return action;
  const lastSegment = url.pathname.replace(/\/+$/, "").split("/").pop()?.toLowerCase() ?? "";
  if (lastSegment === "simulate" || lastSegment === "unsuspend" || lastSegment === "config") {
    return lastSegment;
  }
  return "";
}

export function createReconGuardAdminHandlers(
  options: ReconGuardAdminHandlersOptions,
): ReconGuardAdminHandlers {
  const maxBodyBytes = Math.max(1024, options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES);

  async function checkAuth(
    request: Request,
  ): Promise<{ ok: true; adminId?: string } | { ok: false; response: Response }> {
    let result: ReconAdminAuthResult;
    try {
      result = await options.authorizeAdmin(request);
    } catch {
      result = false;
    }
    if (result === true) return { ok: true };
    if (result && typeof result === "object" && result.ok === true) {
      return { ok: true, adminId: result.adminId };
    }
    return {
      ok: false,
      response: makeNoStoreJson(
        { ok: false, error: "forbidden", message: "Admin authorization required." },
        403,
      ),
    };
  }

  async function handle(request: Request): Promise<Response> {
    const auth = await checkAuth(request);
    if (!auth.ok) return auth.response;

    const method = (request.method || "GET").toUpperCase();
    const url = new URL(request.url);
    const route = resolveRouteAction(url, method);

    if (method === "GET") {
      if (route === "html" || route === "ui") {
        const html = renderReconGuardObservabilityHtml({
          apiBaseUrl: url.pathname,
          title: options.uiTitle ?? "Recon Guard Observability",
        });
        return new Response(html, {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }

      if (route === "status") {
        const limitRaw = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
        const status = await options.guard.getStatus({
          limit: Number.isFinite(limitRaw) ? limitRaw : undefined,
        });
        return makeNoStoreJson(status, 200);
      }

      return makeNoStoreJson(
        { ok: false, error: "unknown_view", message: `Unsupported GET view "${route}".` },
        400,
      );
    }

    if (method === "POST") {
      const parsed = await parseAdminBody(request, maxBodyBytes);
      if (!parsed.ok) return parsed.response;
      const body = parsed.data;

      if (route === "simulate") {
        const pathname = typeof body.pathname === "string" ? body.pathname : "/";
        const simMethod = typeof body.method === "string" ? body.method : "GET";
        const hostname = typeof body.hostname === "string" ? body.hostname : undefined;
        const simQuery =
          typeof body.query === "string"
            ? body.query
            : body.query && typeof body.query === "object" && !Array.isArray(body.query)
              ? (body.query as Record<string, string | undefined>)
              : undefined;
        const simBody =
          typeof body.body === "string" ||
          (body.body && typeof body.body === "object")
            ? (body.body as string | Record<string, unknown> | unknown[])
            : undefined;
        let explicitSignals: Array<ReconSignalKind | ExplicitReconSignalInput> | undefined;
        if (body.explicitSignals !== undefined) {
          if (!Array.isArray(body.explicitSignals)) {
            return makeNoStoreJson(
              {
                ok: false,
                error: "invalid_signal_kind",
                message: "explicitSignals must be an array of known signal kinds.",
              },
              400,
            );
          }
          explicitSignals = [];
          for (const rawItem of body.explicitSignals) {
            if (isKnownReconSignalKind(rawItem)) {
              explicitSignals.push(rawItem);
            } else if (
              rawItem &&
              typeof rawItem === "object" &&
              !Array.isArray(rawItem) &&
              isKnownReconSignalKind((rawItem as Record<string, unknown>).kind)
            ) {
              const rec = rawItem as Record<string, unknown>;
              explicitSignals.push({
                kind: rec.kind as ReconSignalKind,
                reason: typeof rec.reason === "string" ? rec.reason : undefined,
                detail: typeof rec.detail === "string" ? rec.detail : undefined,
              });
            } else {
              return makeNoStoreJson(
                {
                  ok: false,
                  error: "invalid_signal_kind",
                  message: "explicitSignals contains an unrecognized signal kind.",
                },
                400,
              );
            }
          }
        }

        const result = await options.guard.simulate({
          pathname,
          method: simMethod,
          hostname,
          query: simQuery,
          body: simBody,
          graphqlOperationName:
            typeof body.graphqlOperationName === "string" ? body.graphqlOperationName : undefined,
          graphqlQuery: typeof body.graphqlQuery === "string" ? body.graphqlQuery : undefined,
          isGraphqlEndpoint:
            typeof body.isGraphqlEndpoint === "boolean" ? body.isGraphqlEndpoint : undefined,
          explicitSignals,
        });
        return makeNoStoreJson(result, 200);
      }

      if (route === "unsuspend") {
        const actorId = typeof body.actorId === "string" ? body.actorId.trim() : "";
        if (!actorId) {
          return makeNoStoreJson(
            { ok: false, error: "invalid_actor_id", message: "actorId is required." },
            400,
          );
        }
        const reason = typeof body.reason === "string" ? body.reason.trim() : "";
        const result = await options.guard.unsuspend(actorId, {
          reason: reason || undefined,
          adminId: auth.adminId,
        });
        await options.onUnsuspend?.({
          actorId: result.actorId,
          reason: result.reason,
          adminId: auth.adminId,
          previousIncidentId: result.previousIncidentId,
        });
        return makeNoStoreJson(result, 200);
      }

      if (route === "config") {
        const patch: ReconRuntimeConfigPatch = {};
        if ("mode" in body) patch.mode = body.mode as ReconGuardMode;
        if ("windowSec" in body) patch.windowSec = body.windowSec as number;
        if ("throttleThreshold" in body) {
          patch.throttleThreshold = body.throttleThreshold as number;
        }
        if ("suspendThreshold" in body) {
          patch.suspendThreshold = body.suspendThreshold as number;
        }
        if ("honeypotPaths" in body) {
          patch.honeypotPaths = body.honeypotPaths as string[];
        }
        if ("allowLocalhost" in body) {
          patch.allowLocalhost = body.allowLocalhost as boolean;
        }

        try {
          await options.guard.updateConfig(patch, auth.adminId);
          const verifiedConfig = await options.guard.getConfig();
          return makeNoStoreJson({ ok: true, config: verifiedConfig }, 200);
        } catch (err) {
          return makeNoStoreJson(
            {
              ok: false,
              error: "invalid_config",
              message: err instanceof Error ? err.message : "Invalid config patch.",
            },
            400,
          );
        }
      }

      return makeNoStoreJson(
        {
          ok: false,
          error: "unknown_action",
          message: 'Unsupported POST action. Use "simulate", "unsuspend", or "config".',
        },
        400,
      );
    }

    return makeNoStoreJson(
      { ok: false, error: "method_not_allowed", message: `Method ${method} is not supported.` },
      405,
      { Allow: "GET, POST" },
    );
  }

  return {
    handle,
    GET: handle,
    POST: handle,
    onRequest: (context) => handle(context.request),
  };
}

// ---------------------------------------------------------------------------
// 6. Zero-CDN Self-Contained Read / Try / Tune Observability HTML Panel
// ---------------------------------------------------------------------------

export interface RenderReconGuardObservabilityHtmlOptions {
  apiBaseUrl: string;
  title?: string;
  nonce?: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

export function renderReconGuardObservabilityHtml(
  options: RenderReconGuardObservabilityHtmlOptions,
): string {
  const title = escapeHtml(options.title?.trim() || "Recon Guard Observability");
  const apiBase = options.apiBaseUrl.trim().replace(/\/+$/, "") || "/api/admin/recon-guard";
  const nonceAttr = options.nonce?.trim()
    ? ` nonce="${escapeHtml(options.nonce.trim())}"`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style${nonceAttr}>
:root{--bg:#f8f7f4;--card:#ffffff;--ink:#1c1b18;--muted:#66635b;--line:#e4e1d8;--accent:#1f4fd6;--ok:#1d7a46;--warn:#a65f00;--err:#b42318;--mono:ui-monospace,SFMono-Regular,Menlo,monospace;--sans:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
*{box-sizing:border-box}
body{margin:0;padding:24px;background:var(--bg);color:var(--ink);font:14px/1.5 var(--sans)}
.wrap{max-width:1080px;margin:0 auto;display:grid;gap:16px}
header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px}
h1{margin:0;font-size:20px;font-weight:600}
.badge{display:inline-block;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:600;border:1px solid var(--line);background:var(--card)}
.badge.enforce{color:var(--err);border-color:#f3c6c2;background:#fef3f2}
.badge.monitor{color:var(--warn);border-color:#f5d59c;background:#fff8eb}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(310px,1fr));gap:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;display:flex;flex-direction:column;gap:12px}
.card h2{margin:0;font-size:15px;font-weight:600}
.stats{display:flex;gap:12px;flex-wrap:wrap}
.stat{flex:1;min-width:96px;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--bg)}
.stat b{display:block;font-size:18px;font-variant-numeric:tabular-nums}
.stat span{font-size:12px;color:var(--muted)}
label{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--muted)}
input,select,textarea{width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font:13px/1.4 var(--mono);color:var(--ink);background:#fff}
textarea{min-height:84px;resize:vertical}
button{padding:8px 14px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--ink);font:13px/1.2 var(--sans);font-weight:600;cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}
button.danger{background:#fff;border-color:#f3c6c2;color:var(--err)}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
table{width:100%;border-collapse:collapse;font-size:12px}
th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600}
code,pre{font-family:var(--mono);font-size:12px}
pre{margin:0;padding:10px;border-radius:8px;background:var(--bg);border:1px solid var(--line);overflow:auto;max-height:220px}
.muted{color:var(--muted);font-size:12px}
.status-msg{font-size:12px;min-height:18px}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div class="row">
      <h1>${title}</h1>
      <span id="rg-mode-badge" class="badge">loading</span>
    </div>
    <div class="row">
      <button type="button" id="rg-refresh">Refresh Status</button>
    </div>
  </header>

  <section class="card">
    <h2>Read · Live Status &amp; Suspended Actors</h2>
    <div class="stats">
      <div class="stat"><b id="rg-stat-suspended">-</b><span>Suspended</span></div>
      <div class="stat"><b id="rg-stat-elevated">-</b><span>Elevated Risk</span></div>
      <div class="stat"><b id="rg-stat-events">-</b><span>Audit Events</span></div>
    </div>
    <div id="rg-suspended-box" class="muted">Loading suspended actors...</div>
    <div id="rg-risk-box" class="muted"></div>
    <div id="rg-events-box" class="muted"></div>
  </section>

  <div class="grid">
    <section class="card">
      <h2>Try · Dry-Run Simulator</h2>
      <label>Pathname<input id="rg-sim-path" value="/api/graphql"></label>
      <div class="row">
        <label style="flex:1">Method
          <select id="rg-sim-method"><option>POST</option><option>GET</option><option>PUT</option></select>
        </label>
        <label style="flex:2">Query String<input id="rg-sim-query" placeholder="query={__schema{types{name}}}"></label>
      </div>
      <label>Body (JSON or raw)<textarea id="rg-sim-body">{"query":"{ __schema { types { name } } }"}</textarea></label>
      <div class="row"><button type="button" class="primary" id="rg-sim-run">Run Simulation</button><span id="rg-sim-msg" class="status-msg"></span></div>
      <pre id="rg-sim-out">Run a simulation to inspect matched signals without mutating state.</pre>
    </section>

    <section class="card">
      <h2>Tune · Runtime Circuit Breaker</h2>
      <label>Mode
        <select id="rg-cfg-mode">
          <option value="enforce">enforce (active throttle + suspend)</option>
          <option value="monitor">monitor (shadow-test only)</option>
        </select>
      </label>
      <div class="row">
        <label style="flex:1">Throttle Threshold<input id="rg-cfg-throttle" type="number" min="1"></label>
        <label style="flex:1">Suspend Threshold<input id="rg-cfg-suspend" type="number" min="1"></label>
      </div>
      <label>Honeypot Paths (one per line)<textarea id="rg-cfg-traps"></textarea></label>
      <div class="row"><button type="button" class="primary" id="rg-cfg-save">Save &amp; Verify</button><span id="rg-cfg-msg" class="status-msg"></span></div>
    </section>
  </div>
</div>
<script${nonceAttr}>
(() => {
  const API_BASE = ${safeJsonForInlineScript(apiBase)};
  const $ = (id) => document.getElementById(id);

  async function apiFetch(suffix, init) {
    const res = await fetch(API_BASE + suffix, { credentials: "same-origin", ...init });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error || ("HTTP " + res.status));
    return data;
  }

  function clearEl(el) { while (el.firstChild) el.removeChild(el.firstChild); }

  function renderTable(container, heading, columns, rows, emptyText) {
    clearEl(container);
    const titleEl = document.createElement("div");
    titleEl.className = "muted";
    titleEl.style.marginBottom = "6px";
    titleEl.textContent = heading;
    container.appendChild(titleEl);
    if (!rows.length) {
      const empty = document.createElement("div");
      empty.className = "muted";
      empty.textContent = emptyText;
      container.appendChild(empty);
      return;
    }
    const table = document.createElement("table");
    const thead = document.createElement("thead");
    const trh = document.createElement("tr");
    columns.forEach((c) => { const th = document.createElement("th"); th.textContent = c; trh.appendChild(th); });
    thead.appendChild(trh);
    table.appendChild(thead);
    const tbody = document.createElement("tbody");
    rows.forEach((cells) => {
      const tr = document.createElement("tr");
      cells.forEach((cell) => {
        const td = document.createElement("td");
        if (cell instanceof Node) td.appendChild(cell);
        else td.textContent = String(cell ?? "");
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    container.appendChild(table);
  }

  async function unsuspendActor(actorId) {
    const reason = window.prompt("Unsuspend reason for " + actorId + ":", "verified false positive");
    if (reason === null) return;
    await apiFetch("?action=unsuspend", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actorId, reason }),
    });
    await loadStatus();
  }

  async function loadStatus() {
    const data = await apiFetch("?view=status");
    const cfg = data.config || {};
    const badge = $("rg-mode-badge");
    badge.textContent = cfg.mode || "unknown";
    badge.className = "badge " + (cfg.mode === "monitor" ? "monitor" : "enforce");
    $("rg-stat-suspended").textContent = String(data.summary?.suspendedCount ?? 0);
    $("rg-stat-elevated").textContent = String(data.summary?.elevatedRiskCount ?? 0);
    $("rg-stat-events").textContent = String(data.summary?.auditEventCount ?? 0);

    $("rg-cfg-mode").value = cfg.mode || "enforce";
    $("rg-cfg-throttle").value = String(cfg.throttleThreshold ?? 50);
    $("rg-cfg-suspend").value = String(cfg.suspendThreshold ?? 100);
    $("rg-cfg-traps").value = Array.isArray(cfg.honeypotPaths) ? cfg.honeypotPaths.join("\\n") : "";

    const suspendedRows = (data.suspendedActors || []).map((a) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "danger";
      btn.textContent = "Unsuspend";
      btn.addEventListener("click", () => { void unsuspendActor(a.actorId); });
      return [a.actorId, a.score, a.incidentId || "-", (a.recentSignals || []).join(", "), btn];
    });
    renderTable($("rg-suspended-box"), "Suspended Actors", ["Actor", "Score", "Incident", "Signals", "Action"], suspendedRows, "No suspended actors.");

    const riskRows = (data.topRiskActors || []).slice(0, 10).map((a) => [
      a.actorId, a.score, a.suspended ? "suspended" : "active", (a.recentSignals || []).join(", ")
    ]);
    renderTable($("rg-risk-box"), "Top Risk Actors", ["Actor", "Score", "State", "Signals"], riskRows, "No elevated risk actors.");

    const eventRows = (data.recentEvents || []).slice(0, 15).map((e) => [
      new Date(e.atMs).toISOString(), e.type, e.actorId, e.score ?? "-", e.pathname || "-", e.reason || "-"
    ]);
    renderTable($("rg-events-box"), "Recent Audit Events", ["Time (UTC)", "Type", "Actor", "Score", "Path", "Reason"], eventRows, "No audit events yet.");
  }

  $("rg-refresh").addEventListener("click", () => { void loadStatus(); });

  $("rg-sim-run").addEventListener("click", async () => {
    const msg = $("rg-sim-msg");
    msg.textContent = "Running...";
    try {
      const result = await apiFetch("?action=simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pathname: $("rg-sim-path").value,
          method: $("rg-sim-method").value,
          query: $("rg-sim-query").value,
          body: $("rg-sim-body").value,
        }),
      });
      $("rg-sim-out").textContent = JSON.stringify(result, null, 2);
      msg.textContent = "Verdict: " + result.verdict + " (delta +" + result.scoreDelta + ")";
    } catch (err) {
      msg.textContent = err.message || "Simulation failed";
    }
  });

  $("rg-cfg-save").addEventListener("click", async () => {
    const msg = $("rg-cfg-msg");
    msg.textContent = "Saving...";
    try {
      const traps = $("rg-cfg-traps").value.split(/\\r?\\n/).map((s) => s.trim()).filter(Boolean);
      const res = await apiFetch("?action=config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: $("rg-cfg-mode").value,
          throttleThreshold: Number($("rg-cfg-throttle").value),
          suspendThreshold: Number($("rg-cfg-suspend").value),
          honeypotPaths: traps,
        }),
      });
      msg.textContent = "Saved & verified (" + res.config.mode + ", " + res.config.throttleThreshold + "/" + res.config.suspendThreshold + ")";
      await loadStatus();
    } catch (err) {
      msg.textContent = err.message || "Save failed";
    }
  });

  void loadStatus().catch((err) => { $("rg-suspended-box").textContent = err.message || "Failed to load status"; });
})();
</script>
</body>
</html>`;
}
