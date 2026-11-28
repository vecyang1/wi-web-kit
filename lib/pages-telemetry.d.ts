export interface HyperdxPagesEnv {
    HYPERDX_INGEST_KEY?: string;
    HYPERDX_API_KEY?: string;
    HYPERDX_OTLP_URL?: string;
    HYPERDX_INGEST_URL?: string;
    SERVICE_NAME?: string;
    SERVICE_VERSION?: string;
}
export interface HyperdxPagesContext {
    request: Request;
    env: HyperdxPagesEnv;
}
export interface HyperdxTelemetryHandlerOptions {
    defaultServiceName: string;
    defaultEndpoint?: string;
    serviceVersion?: string;
    allowedActions?: Iterable<string>;
    errorActions?: Iterable<string>;
    maxAttributes?: number;
    maxStringLength?: number;
    maxBodyBytes?: number;
    fetchImpl?: typeof fetch;
}
export declare function createHyperdxTelemetryHandler(options: HyperdxTelemetryHandlerOptions): (context: HyperdxPagesContext) => Promise<Response>;
