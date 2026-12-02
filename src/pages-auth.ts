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

export const PBKDF2_ITERATIONS = 100_000;
export const PBKDF2_PREFIX = "pbkdf2_sha256";
const PBKDF2_SALT_BYTES = 16;
const PBKDF2_HASH_BITS = 256;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const DEFAULT_SESSION_COOKIE_RE = /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=[^;\s]+/;

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function hostnameOf(originOrUrl: string): string {
  if (!originOrUrl) return "";
  try {
    return new URL(originOrUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Native Web Crypto PBKDF2-SHA256 password hasher.
 * Format: `pbkdf2_sha256:<iterations>:<saltHex>:<hashHex>`
 */
export async function hashPasswordPbkdf2(
  password: string,
  iterations: number = PBKDF2_ITERATIONS,
): Promise<string> {
  if (typeof password !== "string" || password.length === 0) {
    throw new Error("Password must be a non-empty string.");
  }
  const safeIterations =
    Number.isInteger(iterations) && iterations >= 10_000 && iterations <= PBKDF2_ITERATIONS
      ? iterations
      : PBKDF2_ITERATIONS;
  const salt = new Uint8Array(PBKDF2_SALT_BYTES);
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derivedBuffer = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt,
      iterations: safeIterations,
    },
    keyMaterial,
    PBKDF2_HASH_BITS,
  );
  const derivedBytes = new Uint8Array(derivedBuffer);
  return `${PBKDF2_PREFIX}:${safeIterations}:${bytesToHex(salt)}:${bytesToHex(derivedBytes)}`;
}

/**
 * Constant-time PBKDF2-SHA256 verifier compatible with `betterAuth.emailAndPassword.password.verify`.
 */
export async function verifyPasswordPbkdf2(data: {
  hash: string;
  password: string;
}): Promise<boolean> {
  if (!data || typeof data.hash !== "string" || typeof data.password !== "string") {
    return false;
  }
  const parts = data.hash.split(":");
  if (parts.length !== 4 || parts[0] !== PBKDF2_PREFIX) {
    return false;
  }
  const iterations = Number.parseInt(parts[1], 10);
  if (!Number.isFinite(iterations) || iterations < 10_000 || iterations > PBKDF2_ITERATIONS) {
    return false;
  }
  const salt = hexToBytes(parts[2]);
  const expected = hexToBytes(parts[3]);
  if (!salt || !expected || salt.byteLength < 8 || expected.byteLength !== PBKDF2_HASH_BITS / 8) {
    return false;
  }

  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(data.password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derivedBuffer = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: salt as Uint8Array<ArrayBuffer>,
      iterations,
    },
    keyMaterial,
    expected.byteLength * 8,
  );
  return constantTimeEqual(new Uint8Array(derivedBuffer), expected);
}

/**
 * Fast cookie presence check allowing unauthenticated guest requests to skip DB lookups.
 */
export function hasSessionCookie(request: Request, cookiePrefix?: string): boolean {
  const cookie = request.headers.get("cookie");
  if (!cookie) return false;
  if (!cookiePrefix || cookiePrefix === "better-auth") {
    return DEFAULT_SESSION_COOKIE_RE.test(cookie);
  }
  const escaped = cookiePrefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(?:^|;\\s*)(?:__Secure-)?${escaped}\\.session_token=[^;\\s]+`);
  return pattern.test(cookie);
}

/**
 * Extracts a Bearer token from `Authorization` or an explicit `X-API-Key` header.
 */
export function extractBearerOrApiKey(request: Request): string | null {
  const authHeader = request.headers.get("authorization");
  if (authHeader) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (match?.[1]?.trim()) {
      return match[1].trim();
    }
  }
  const xApiKey = request.headers.get("x-api-key");
  if (xApiKey && xApiKey.trim()) {
    return xApiKey.trim();
  }
  return null;
}

/**
 * Matches `@better-auth/api-key` default SHA-256 base64url unpadded key hash.
 */
export async function hashApiKeyForLookup(rawKey: string): Promise<string> {
  const encoded = new TextEncoder().encode(rawKey);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return bytesToBase64Url(new Uint8Array(digest));
}

export function isLocalOrigin(originOrUrl: string): boolean {
  return LOCAL_HOSTS.has(hostnameOf(originOrUrl));
}

export function resolveRequestOrigin(request: Request, fallbackOrigin = "http://127.0.0.1:8788"): string {
  try {
    const reqUrl = new URL(request.url);
    if (reqUrl.origin && reqUrl.origin !== "null") {
      return reqUrl.origin.replace(/\/+$/, "");
    }
  } catch {
    // Fall back below
  }
  return fallbackOrigin.replace(/\/+$/, "");
}

export interface AuthSecretResolution {
  secret: string | null;
  source: "env" | "dev_fallback" | null;
}

/**
 * Resolves `BETTER_AUTH_SECRET` from env (min 16 chars) or permits a localhost-only dev fallback.
 */
export function resolveAuthSecret(
  env: { BETTER_AUTH_SECRET?: string } | undefined,
  requestOrigin: string,
  devFallbackSecret: string,
): AuthSecretResolution {
  const configured =
    typeof env?.BETTER_AUTH_SECRET === "string" ? env.BETTER_AUTH_SECRET.trim() : "";
  if (configured.length >= 16) {
    return { secret: configured, source: "env" };
  }
  if (isLocalOrigin(requestOrigin) && devFallbackSecret.trim().length >= 16) {
    return { secret: devFallbackSecret.trim(), source: "dev_fallback" };
  }
  return { secret: null, source: null };
}

export interface BuildTrustedOriginsOptions {
  request?: Request;
  staticOrigins?: string[];
  envOrigins?: Array<string | undefined>;
  previewOriginPattern?: RegExp;
  fallbackOrigin?: string;
}

export function buildTrustedOrigins(options: BuildTrustedOriginsOptions): string[] {
  const origins = new Set<string>(options.staticOrigins ?? []);
  for (const candidate of options.envOrigins ?? []) {
    if (typeof candidate === "string" && candidate.trim()) {
      try {
        origins.add(new URL(candidate.trim()).origin);
      } catch {
        // Ignore malformed origin values
      }
    }
  }

  if (options.request) {
    const reqOrigin = resolveRequestOrigin(options.request, options.fallbackOrigin);
    if (
      isLocalOrigin(reqOrigin) ||
      (options.previewOriginPattern && options.previewOriginPattern.test(reqOrigin))
    ) {
      origins.add(reqOrigin);
    }

    const originHeader = options.request.headers.get("origin");
    if (originHeader) {
      const trimmed = originHeader.trim().replace(/\/+$/, "");
      if (
        isLocalOrigin(trimmed) ||
        (options.previewOriginPattern && options.previewOriginPattern.test(trimmed))
      ) {
        origins.add(trimmed);
      }
    }
  }

  return Array.from(origins);
}

export function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

export function errorResponse(
  status: number,
  error: string,
  message: string,
  extra?: Record<string, unknown> & { headers?: Record<string, string> },
): Response {
  const { headers, ...rest } = extra ?? {};
  const payload: Record<string, unknown> = { ok: false, error, message, ...rest };
  return jsonResponse(payload, status, headers);
}

export type ParsedJsonBodyResult =
  | { ok: true; data: Record<string, unknown>; byteLength: number }
  | { ok: false; response: Response };

export async function parseJsonObjectBody(
  request: Request,
  maxBytes = 256 * 1024,
): Promise<ParsedJsonBodyResult> {
  const declared = request.headers.get("content-length");
  if (declared) {
    const size = Number.parseInt(declared, 10);
    if (Number.isFinite(size) && size > maxBytes) {
      return {
        ok: false,
        response: errorResponse(
          413,
          "payload_too_large",
          `Request body exceeds ${maxBytes} byte ceiling.`,
        ),
      };
    }
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return {
      ok: false,
      response: errorResponse(400, "invalid_body", "Unable to read request body."),
    };
  }

  const byteLength = new TextEncoder().encode(rawText).byteLength;
  if (byteLength === 0) {
    return {
      ok: false,
      response: errorResponse(400, "empty_body", "Request body is empty."),
    };
  }
  if (byteLength > maxBytes) {
    return {
      ok: false,
      response: errorResponse(
        413,
        "payload_too_large",
        `Request body exceeds ${maxBytes} byte ceiling.`,
      ),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      response: errorResponse(400, "invalid_json", "Request body must be valid JSON."),
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      response: errorResponse(400, "invalid_input", "Request body must be a JSON object."),
    };
  }

  return { ok: true, data: parsed as Record<string, unknown>, byteLength };
}

export function extractParam(
  params: Record<string, string | string[] | undefined>,
  key: string,
): string {
  const raw = params[key];
  if (Array.isArray(raw)) return raw.join("/").trim();
  return typeof raw === "string" ? raw.trim() : "";
}

/**
 * Neutral Chinese (`zh`) error copy overrides for `@better-auth/i18n`.
 * Direct, actionable, and free of honorific filler words.
 */
export const ZH_AUTH_ERROR_OVERRIDES: Readonly<Record<string, string>> = Object.freeze({
  USER_NOT_FOUND: "未找到该账号，核对邮箱或注册新账号",
  FAILED_TO_CREATE_USER: "创建账号失败，稍后重试",
  FAILED_TO_CREATE_SESSION: "建立登录会话失败，刷新页面后重试",
  FAILED_TO_UPDATE_USER: "更新账号信息失败，稍后重试",
  FAILED_TO_GET_SESSION: "读取登录会话失败，重新登录",
  INVALID_PASSWORD: "当前密码不正确，核对后重试",
  INVALID_EMAIL: "邮箱格式不正确，核对后重试",
  INVALID_EMAIL_OR_PASSWORD: "邮箱或密码不正确，核对后重试",
  SOCIAL_ACCOUNT_ALREADY_LINKED: "该第三方账号已绑定其他用户",
  PROVIDER_NOT_FOUND: "当前未启用该登录方式",
  INVALID_TOKEN: "验证链接无效或已过期，重新发起验证",
  TOKEN_EXPIRED: "验证链接已过期，重新发起验证",
  ID_TOKEN_NOT_SUPPORTED: "该登录方式不支持当前身份令牌",
  FAILED_TO_GET_USER_INFO: "获取第三方账号资料失败，稍后重试",
  USER_EMAIL_NOT_FOUND: "第三方账号未返回邮箱地址",
  EMAIL_NOT_VERIFIED: "邮箱尚未验证，先完成验证再登录",
  PASSWORD_TOO_SHORT: "密码长度不足，至少需要 8 位",
  PASSWORD_TOO_LONG: "密码长度超出上限，最多 128 位",
  USER_ALREADY_EXISTS: "该邮箱已注册，直接登录或更换邮箱",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "该邮箱已注册，直接登录或更换邮箱",
  EMAIL_CAN_NOT_BE_UPDATED: "当前不支持修改登录邮箱",
  CREDENTIAL_ACCOUNT_NOT_FOUND: "该账号未设置密码登录方式",
  SESSION_EXPIRED: "登录状态已过期，重新登录",
  FAILED_TO_UNLINK_LAST_ACCOUNT: "不能解绑唯一的登录方式",
  ACCOUNT_NOT_FOUND: "未找到对应的账号绑定记录",
  USER_ALREADY_HAS_PASSWORD: "该账号已设置密码，使用修改密码功能",
  VALIDATION_ERROR: "提交内容格式有误，检查输入项后重试",
  CHANGE_EMAIL_DISABLED: "当前未开启自行修改邮箱功能",
  CROSS_SITE_NAVIGATION_LOGIN_BLOCKED: "跨站登录请求已被拦截，直接打开本站地址再登录",
  INVALID_ORIGIN: "请求来源不在允许范围内，直接从本站访问",
  MISSING_OR_NULL_ORIGIN: "请求缺少来源标识，直接从本站访问",
  INVALID_CALLBACK_URL: "登录跳转地址不被允许",
  INVALID_REDIRECT_URL: "跳转地址不被允许",
  INVALID_ERROR_CALLBACK_URL: "错误回调地址不被允许",
  INVALID_NEW_USER_CALLBACK_URL: "新用户跳转地址不被允许",
  CALLBACK_URL_REQUIRED: "缺少登录跳转地址，从本站重新发起",
  FAILED_TO_CREATE_VERIFICATION: "生成验证记录失败，稍后重试",
  FIELD_NOT_ALLOWED: "该字段不允许修改",
  ASYNC_VALIDATION_NOT_SUPPORTED: "当前登录校验配置异常，稍后重试",
  METHOD_NOT_ALLOWED_DEFER_SESSION_REQUIRED: "会话刷新配置异常，稍后重试",
  BODY_MUST_BE_AN_OBJECT: "请求体格式无效，刷新页面后重试",
  TOO_MANY_REQUESTS: "操作过于频繁，稍后再试",
});
