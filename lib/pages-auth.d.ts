/**
 * Zero-dependency Cloudflare Pages Functions & edge auth/HTTP helpers for Better Auth v1.7+ on D1.
 *
 * - Native Web Crypto PBKDF2-SHA256 password hashing/verification (<2ms CPU in workerd, avoiding
 *   Cloudflare Workers Free-tier Error 1102 timeouts caused by pure-JS scrypt).
 * - Guest zero-DB fast-path session cookie detection, Bearer / X-API-Key extraction, and
 *   `@better-auth/api-key`-compatible SHA-256 base64url key hashing.
 * - Origin/secret resolution, no-store JSON/error response builders, bounded JSON body parsing.
 * - Neutral Chinese (`zh`) Better Auth error copy overrides free of honorific filler words.
 */
export declare const PBKDF2_ITERATIONS = 100000;
export declare const PBKDF2_PREFIX = "pbkdf2_sha256";
/**
 * Native Web Crypto PBKDF2-SHA256 password hasher.
 * Format: `pbkdf2_sha256:<iterations>:<saltHex>:<hashHex>`
 */
export declare function hashPasswordPbkdf2(password: string, iterations?: number): Promise<string>;
/**
 * Constant-time PBKDF2-SHA256 verifier compatible with `betterAuth.emailAndPassword.password.verify`.
 */
export declare function verifyPasswordPbkdf2(data: {
    hash: string;
    password: string;
}): Promise<boolean>;
/**
 * Fast cookie presence check allowing unauthenticated guest requests to skip DB lookups.
 */
export declare function hasSessionCookie(request: Request, cookiePrefix?: string): boolean;
/**
 * Extracts a Bearer token from `Authorization` or an explicit `X-API-Key` header.
 */
export declare function extractBearerOrApiKey(request: Request): string | null;
/**
 * Matches `@better-auth/api-key` default SHA-256 base64url unpadded key hash.
 */
export declare function hashApiKeyForLookup(rawKey: string): Promise<string>;
export declare function isLocalOrigin(originOrUrl: string): boolean;
export declare function resolveRequestOrigin(request: Request, fallbackOrigin?: string): string;
export interface AuthSecretResolution {
    secret: string | null;
    source: "env" | "dev_fallback" | null;
}
/**
 * Resolves `BETTER_AUTH_SECRET` from env (min 16 chars) or permits a localhost-only dev fallback.
 */
export declare function resolveAuthSecret(env: {
    BETTER_AUTH_SECRET?: string;
} | undefined, requestOrigin: string, devFallbackSecret: string): AuthSecretResolution;
export interface BuildTrustedOriginsOptions {
    request?: Request;
    staticOrigins?: string[];
    envOrigins?: Array<string | undefined>;
    previewOriginPattern?: RegExp;
    fallbackOrigin?: string;
}
export declare function buildTrustedOrigins(options: BuildTrustedOriginsOptions): string[];
export declare function jsonResponse(body: unknown, status?: number, extraHeaders?: Record<string, string>): Response;
export declare function errorResponse(status: number, error: string, message: string, extra?: Record<string, unknown> & {
    headers?: Record<string, string>;
}): Response;
export type ParsedJsonBodyResult = {
    ok: true;
    data: Record<string, unknown>;
    byteLength: number;
} | {
    ok: false;
    response: Response;
};
export declare function parseJsonObjectBody(request: Request, maxBytes?: number): Promise<ParsedJsonBodyResult>;
export declare function extractParam(params: Record<string, string | string[] | undefined>, key: string): string;
/**
 * Neutral Chinese (`zh`) error copy overrides for `@better-auth/i18n`.
 * Direct, actionable, and free of honorific filler words.
 */
export declare const ZH_AUTH_ERROR_OVERRIDES: Readonly<Record<string, string>>;
