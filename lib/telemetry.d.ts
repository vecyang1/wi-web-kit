export type TelemetryScalar = string | number | boolean;
export type TelemetryAttributes = Record<string, unknown>;
export interface TelemetryPolicy {
    readonly serviceName: string;
    readonly scopeName: string;
    readonly consoleCapture: false;
    readonly advancedNetworkCapture: false;
    readonly sliderDebounceMs: number;
    readonly forbidBinaryPayloads: true;
}
export interface ParsedSentryDsn {
    envelopeUrl: string;
    projectId: string;
    host: string;
}
export interface TelemetryClientOptions {
    serviceName: string;
    appVersion?: string;
    sentryDsn?: string;
    enabled?: boolean;
    endpoint?: string;
    environment?: string;
    /** Minimum enforced floor is 400ms to prevent high-frequency slider floods. */
    debounceMs?: number;
    idleFallbackMs?: number;
    win?: Window;
    fetchImpl?: typeof fetch;
}
export interface TelemetryClient {
    readonly policy: TelemetryPolicy;
    isLiveEnabled(): boolean;
    initIdle(): () => void;
    reportException(err: unknown, context?: TelemetryAttributes): boolean;
    trackAction(action: string, attributes?: TelemetryAttributes): boolean;
    trackSettingChange(setting: string, value: TelemetryScalar): void;
    reportHandledError(error: unknown, context?: TelemetryAttributes, actionName?: string): void;
    dispose(): void;
}
export interface SentryDsnGuardOptions {
    enableEnvVar?: string;
    dsnEnvVar?: string;
    enabledValue?: string;
    serviceName?: string;
}
export interface ViteResolvedConfigLike {
    command: string;
    env?: Record<string, unknown>;
}
export interface WiVitePlugin {
    name: string;
    configResolved(config: ViteResolvedConfigLike): void;
}
export declare function createTelemetryPolicy(serviceName: string, debounceMs?: number): TelemetryPolicy;
export declare function parseSentryDsn(dsn: string): ParsedSentryDsn | null;
export declare function scrubSensitiveText(input: string, maxLen?: number): string;
export declare function sanitizeTelemetryAttributes(raw?: TelemetryAttributes): Record<string, TelemetryScalar>;
export declare function createTelemetryClient(options: TelemetryClientOptions): TelemetryClient;
/**
 * Fail-closed Vite build guard: aborts production telemetry builds
 * (`VITE_ENABLE_TELEMETRY=1`) when `VITE_SENTRY_DSN` is missing or malformed.
 */
export declare function wiSentryDsnGuard(options?: SentryDsnGuardOptions): WiVitePlugin;
