/**
 * Zero-runtime-dependency Authenticated Recon Trap, Graduated Auto-Circuit-Breaker,
 * and Admin UI Observability module for Cloudflare Workers/Pages, Next.js App Router/Edge,
 * Better Auth, Apollo Server v4, and Node.js.
 */
export type ReconSignalKind = "graphql_introspection" | "honeypot_route" | "cross_tenant_idor" | "unknown_graphql_operation" | "malformed_enum_probe" | "unknown_api_404";
export type ReconGuardMode = "enforce" | "monitor";
export type ReconAction = "allow" | "throttle" | "suspend";
export type ReconAuditEventType = "signal" | "throttle" | "alert" | "suspend" | "unsuspend" | "config_update";
export declare const DEFAULT_RECON_WEIGHTS: Readonly<Record<ReconSignalKind, number>>;
export declare const DEFAULT_HONEYPOT_PATHS: readonly string[];
export declare const DEFAULT_GRAPHQL_PATHS: readonly string[];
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
    recordSignal(actorId: string, kind: ReconSignalKind, options?: {
        pathname?: string;
        reason?: string;
        detail?: string;
    }): Promise<ReconDecision>;
    recordReconSignal(actorId: string, kind: ReconSignalKind, options?: {
        pathname?: string;
        reason?: string;
        detail?: string;
    }): Promise<ReconDecision>;
    evaluateInput(actorId: string, input: ReconEvaluationInput): Promise<ReconDecision>;
    simulate(input: ReconEvaluationInput): Promise<ReconSimulationResult>;
    unsuspend(actorId: string, options?: {
        reason?: string;
        adminId?: string;
    }): Promise<ReconUnsuspendResult>;
    getActor(actorId: string): Promise<ReconActorState | null>;
    getConfig(): Promise<ReconActiveConfig>;
    updateConfig(patch: ReconRuntimeConfigPatch, adminId?: string): Promise<ReconActiveConfig>;
    getStatus(options?: {
        limit?: number;
    }): Promise<ReconGuardStatusSnapshot>;
    buildBlockResponse(decision: ReconDecision): Response | undefined;
}
export interface MemoryReconRiskStoreOptions {
    now?: () => number;
    maxAuditEvents?: number;
}
export declare class MemoryReconRiskStore implements ReconRiskStore {
    private readonly actors;
    private readonly auditEvents;
    private runtimeConfig;
    private readonly now;
    private readonly defaultMaxAuditEvents;
    constructor(options?: MemoryReconRiskStoreOptions);
    private pruneExpired;
    getActor(actorId: string): Promise<ReconActorState | null>;
    setActor(actorId: string, state: ReconActorState, ttlSec: number): Promise<void>;
    deleteActor(actorId: string): Promise<void>;
    listActors(limit?: number): Promise<ReconActorState[]>;
    appendAuditEvent(event: ReconAuditEvent, maxEvents?: number): Promise<void>;
    listAuditEvents(limit?: number): Promise<ReconAuditEvent[]>;
    getRuntimeConfig(): Promise<ReconRuntimeConfigPatch | null>;
    setRuntimeConfig(patch: ReconRuntimeConfigPatch): Promise<void>;
}
export interface CloudflareKvNamespaceLike {
    get(key: string, type?: "text" | "json"): Promise<unknown>;
    put(key: string, value: string, options?: {
        expirationTtl?: number;
    }): Promise<void>;
    delete(key: string): Promise<void>;
    list?(options?: {
        prefix?: string;
        limit?: number;
    }): Promise<{
        keys: Array<{
            name: string;
        }>;
    }>;
}
export interface KvReconRiskStoreOptions {
    prefix?: string;
    maxAuditEvents?: number;
    maxIndexedActors?: number;
}
export declare class KvReconRiskStore implements ReconRiskStore {
    private readonly kv;
    private readonly prefix;
    private readonly defaultMaxAuditEvents;
    private readonly maxIndexedActors;
    constructor(kv: CloudflareKvNamespaceLike, options?: KvReconRiskStoreOptions);
    private actorKey;
    private indexKey;
    private auditKey;
    private configKey;
    private readJson;
    private readActorIndex;
    private writeActorIndex;
    getActor(actorId: string): Promise<ReconActorState | null>;
    setActor(actorId: string, state: ReconActorState, ttlSec: number): Promise<void>;
    deleteActor(actorId: string): Promise<void>;
    listActors(limit?: number): Promise<ReconActorState[]>;
    appendAuditEvent(event: ReconAuditEvent, maxEvents?: number): Promise<void>;
    listAuditEvents(limit?: number): Promise<ReconAuditEvent[]>;
    getRuntimeConfig(): Promise<ReconRuntimeConfigPatch | null>;
    setRuntimeConfig(patch: ReconRuntimeConfigPatch): Promise<void>;
}
export interface UpstashRedisReconRiskStoreOptions {
    url: string;
    token: string;
    prefix?: string;
    maxAuditEvents?: number;
    fetchImpl?: typeof fetch;
}
export declare class UpstashRedisReconRiskStore implements ReconRiskStore {
    private readonly pipelineUrl;
    private readonly token;
    private readonly prefix;
    private readonly defaultMaxAuditEvents;
    private readonly fetchImpl;
    constructor(options: UpstashRedisReconRiskStoreOptions);
    private actorKey;
    private indexKey;
    private auditKey;
    private configKey;
    private pipeline;
    private parseJson;
    getActor(actorId: string): Promise<ReconActorState | null>;
    setActor(actorId: string, state: ReconActorState, ttlSec: number): Promise<void>;
    deleteActor(actorId: string): Promise<void>;
    listActors(limit?: number): Promise<ReconActorState[]>;
    appendAuditEvent(event: ReconAuditEvent, maxEvents?: number): Promise<void>;
    listAuditEvents(limit?: number): Promise<ReconAuditEvent[]>;
    getRuntimeConfig(): Promise<ReconRuntimeConfigPatch | null>;
    setRuntimeConfig(patch: ReconRuntimeConfigPatch): Promise<void>;
}
export declare function evaluateReconSignals(input: ReconEvaluationInput, options?: ReconDetectorOptions): ReconEvaluationResult;
export declare function createReconGuard(options?: ReconGuardOptions): ReconGuard;
/**
 * Convenience helper for REST / Next.js / Better Auth handlers to explicitly report
 * `unknown_api_404`, `malformed_enum_probe`, `cross_tenant_idor`, or other recon signals.
 */
export declare function recordReconSignal(guard: Pick<ReconGuard, "recordSignal">, actorId: string, kind: ReconSignalKind, options?: {
    pathname?: string;
    reason?: string;
    detail?: string;
}): Promise<ReconDecision>;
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
            headers?: {
                get(name: string): string | null | undefined;
            };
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
export declare function createApolloReconPlugin(guard: Pick<ReconGuard, "evaluateInput" | "getConfig">, options?: ApolloReconPluginOptions): ApolloReconPlugin;
export type ReconAdminAuthResult = boolean | {
    ok: boolean;
    adminId?: string;
};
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
    onRequest(context: {
        request: Request;
    }): Promise<Response>;
}
export declare function createReconGuardAdminHandlers(options: ReconGuardAdminHandlersOptions): ReconGuardAdminHandlers;
export interface RenderReconGuardObservabilityHtmlOptions {
    apiBaseUrl: string;
    title?: string;
    nonce?: string;
}
export declare function renderReconGuardObservabilityHtml(options: RenderReconGuardObservabilityHtmlOptions): string;
