export interface TurnstileRenderOptions {
    sitekey: string;
    size?: "invisible" | "compact" | "normal";
    execution?: "render" | "execute";
    callback?: (token: string) => void;
    "error-callback"?: () => void;
    "expired-callback"?: () => void;
}
export interface TurnstileApi {
    render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
    execute: (widgetId: string) => void;
    reset?: (widgetId: string) => void;
    remove?: (widgetId: string) => void;
}
export interface TurnstileConfig {
    siteKey?: string;
    enabled?: boolean;
    allowLocalhost?: boolean;
    timeoutMs?: number;
}
export interface TurnstileClient {
    configure(config: TurnstileConfig): void;
    configure(siteKey: string | undefined, enabled: boolean, options?: Pick<TurnstileConfig, "allowLocalhost" | "timeoutMs">): void;
    isActive(): boolean;
    loadScript(): Promise<TurnstileApi | null>;
    acquireToken(forceFresh?: boolean): Promise<string | null>;
    reset(): void;
}
export declare function createTurnstileClient(initial?: TurnstileConfig & {
    win?: Window;
}): TurnstileClient;
export declare const configureTurnstile: {
    (config: TurnstileConfig): void;
    (siteKey: string | undefined, enabled: boolean, options?: Pick<TurnstileConfig, "allowLocalhost" | "timeoutMs">): void;
};
export declare const isTurnstileActive: () => boolean;
export declare const loadTurnstileScript: () => Promise<TurnstileApi | null>;
export declare const acquireTurnstileToken: (forceFresh?: boolean) => Promise<string | null>;
export declare const resetTurnstileState: () => void;
