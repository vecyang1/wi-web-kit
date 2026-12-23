# wi-web-kit

Shared lightweight frontend platform kit for Cloudflare Pages + React/Vite web applications.

Zero runtime dependencies. Precompiled ESM + TypeScript declarations (`lib/`) ship directly in the repository so remote build containers can install directly from GitHub without running extra build steps or holding private tokens.

## Install

```bash
npm install "wi-web-kit@github:vecyang1/wi-web-kit#v0.8.0"
```

## Sub-Entrypoints

### 1. `wi-web-kit/telemetry`

Privacy-first browser telemetry facade (HyperDX same-origin proxy + `requestIdleCallback`-deferred Sentry Envelope reporting) plus fail-closed Vite DSN guard.

Enforced defaults:
- `consoleCapture: false`
- `advancedNetworkCapture: false`
- Minimum `400ms` slider debounce floor
- Automatic stripping of binary payloads (`Blob`, `Uint8Array`, `data:`, `blob:`, long base64) and sensitive keys (`token`, `secret`, `password`, `api_key`, etc.)

```ts
// src/lib/telemetry.ts
import { createTelemetryClient } from "wi-web-kit/telemetry";

export const telemetry = createTelemetryClient({
  serviceName: "my-web-app",
  appVersion: "1.0.0",
  sentryDsn: import.meta.env.VITE_SENTRY_DSN,
  enabled: import.meta.env.VITE_ENABLE_TELEMETRY === "1",
});
```

```ts
// vite.config.ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { wiSentryDsnGuard } from "wi-web-kit/telemetry";

export default defineConfig({
  plugins: [react(), wiSentryDsnGuard({ serviceName: "my-web-app" })],
});
```

### 2. `wi-web-kit/pages-telemetry`

Cloudflare Pages Function OTLP forwarding factory. Keeps `functions/api/telemetry.ts` to 5 lines:

```ts
// functions/api/telemetry.ts
import { createHyperdxTelemetryHandler } from "wi-web-kit/pages-telemetry";

export const onRequestPost = createHyperdxTelemetryHandler({
  defaultServiceName: "my-web-app",
  defaultEndpoint: "https://logs.example.com/v1/logs",
});
```

### 2a. `wi-web-kit/request-logs`

In-app API request logs with a hot/cold dual write: a short-retention, tenant-scoped hot store (D1 / SQLite or memory) that operators, CLIs and MCP agents can read back by `x-request-id`, plus a non-blocking OTLP `/v1/logs` cold sink for long retention. Zero runtime dependencies; only Web Standard APIs.

- `createRequestLoggerMiddleware`: `x-request-id` in/out (exposed for CORS), timing, thrown-error capture + rethrow, `waitUntil`-only writes, `shouldLog` for `< 400` (`>= 400` always logged), error/MCP body extraction (`error_code`, `fix`, JSON-RPC errors).
- `D1RequestLogStore` / `MemoryRequestLogStore`: one `db.batch()` per list, cursor pagination, filters, `allowed_tenants` isolation (foreign and unscoped rows are invisible), `prune()`.
- `getRequestLogsD1Ddl({ tenantColumn: "brand_slug" })` / `REQUEST_LOGS_D1_DDL`: table `api_request_logs` + 5 indexes.
- `createHyperdxRequestLogSink`, `createRequestLogsHandlers`, `createRequestLogsMcpTools` (`list_logs`, `get_log`), `renderRequestLogsViewHtml`.
- Zero-bundler Pages Functions can vendor `lib/request-logs-standalone.js` verbatim (single ESM file, no imports).

```ts
// functions/_middleware.ts
import {
  D1RequestLogStore,
  createHyperdxRequestLogSink,
  createRequestLoggerMiddleware,
} from "wi-web-kit/request-logs";

const QUIET = new Set(["/api/health", "/api/logs"]);

export const onRequest = createRequestLoggerMiddleware({
  store: (ctx) => new D1RequestLogStore(ctx.env.DB, { tenantColumn: "brand_slug" }),
  sinks: (ctx) => [
    createHyperdxRequestLogSink({
      endpoint: ctx.env.HYPERDX_OTLP_URL,
      ingestionKey: ctx.env.HYPERDX_INGESTION_KEY,
      serviceName: "my-app",
      serviceVersion: "1.0.0",
    }),
  ],
  shouldLog: ({ path, method }) => !(method === "GET" && QUIET.has(path)),
});

// functions/api/logs.ts
import { D1RequestLogStore, createRequestLogsHandlers } from "wi-web-kit/request-logs";
const handlers = createRequestLogsHandlers({
  store: (ctx) => new D1RequestLogStore(ctx.env.DB, { tenantColumn: "brand_slug" }),
  resolveAllowedTenants: (ctx) => ctx.data.allowedTenants ?? null, // null = platform operator
});
export const onRequestGet = (ctx) => {
  const id = new URL(ctx.request.url).searchParams.get("id");
  return id ? handlers.handleGetById(ctx, id) : handlers.handleList(ctx);
};

// Daily cron: await new D1RequestLogStore(env.DB).prune({ retentionDays: 14, maxRows: 50000 });
```

Rows store sanitized values only: sensitive keys are redacted, emails / bearer tokens / API keys / JWTs / binary blobs are scrubbed, query values are never stored (keys only), `detail` is capped at ~2 KB and `user_agent` at 160 chars.

### 2b. `wi-web-kit/pages-auth`

Zero-dependency Cloudflare Pages Functions auth & HTTP primitives for Better Auth v1.7+ on D1:
- Native Web Crypto PBKDF2-SHA256 (`hashPasswordPbkdf2` / `verifyPasswordPbkdf2`, `100,000` iterations, `<2ms` CPU in `workerd` — avoids Workers Free `Error 1102` scrypt timeouts)
- Guest zero-DB fast-path cookie detection (`hasSessionCookie`), Bearer / `X-API-Key` extraction (`extractBearerOrApiKey`), `@better-auth/api-key` SHA-256 base64url lookup hashing (`hashApiKeyForLookup`)
- Fail-closed secret/origin helpers (`resolveAuthSecret`, `buildTrustedOrigins`, `isLocalOrigin`, `resolveRequestOrigin`) and no-store JSON/body helpers (`jsonResponse`, `errorResponse`, `parseJsonObjectBody`, `extractParam`)
- Neutral Chinese error copy base (`ZH_AUTH_ERROR_OVERRIDES`) for `@better-auth/i18n`

```ts
import {
  ZH_AUTH_ERROR_OVERRIDES,
  hashPasswordPbkdf2,
  hasSessionCookie,
  verifyPasswordPbkdf2,
} from "wi-web-kit/pages-auth";
```

### 2c. `wi-web-kit/recon-guard`

Zero-runtime-dependency Authenticated Recon Trap, Graduated Auto-Circuit-Breaker, and Admin UI Observability for Cloudflare Workers/Pages, Next.js App Router/Edge, Better Auth, Apollo Server v4, and Node.js:
- **Portable risk stores (`ReconRiskStore`)**: `MemoryReconRiskStore` (tests / single-instance dev with sliding-window TTL), `KvReconRiskStore` (Cloudflare Workers KV duck-typed `get`/`put`/`delete`), and `UpstashRedisReconRiskStore` (Upstash REST `/pipeline` over Web Standard `fetch`, zero SDK dependency)
- **Zero-false-positive detectors (`evaluateReconSignals`)**: GraphQL introspection (`__schema` / `__type(` with string/comment stripping, optional `allowLocalhost` bypass, and optional `allowedOperations` persisted-query allowlist), configurable honeypot routes (`DEFAULT_HONEYPOT_PATHS`), plus explicit `recordReconSignal` hooks for `unknown_api_404`, `malformed_enum_probe`, and `cross_tenant_idor`
- **Graduated circuit breaker (`createReconGuard`)**: `allow` -> `throttle` (`429` + `Retry-After` + single `onAlert` per window) -> `suspend` (`403` structured JSON with `code: "ACCOUNT_TEMPORARILY_SUSPENDED"`, `incidentId`, `appealUrl`, and `onSuspend` hook for Better Auth `revokeUserSessions()` + DB flag); supports `mode: "monitor"` shadow-testing before enforcing
- **Apollo Server v4 plugin (`createApolloReconPlugin`)**: catches `INTROSPECTION_DISABLED` and `BAD_USER_INPUT` in `didEncounterErrors`
- **Admin UI observability**: `createReconGuardAdminHandlers` (`GET ?view=status`, `POST ?action=simulate`, `POST ?action=unsuspend`, `POST ?action=config` with read-after-write verification) and `renderReconGuardObservabilityHtml` (self-contained zero-CDN Read / Try / Tune console)

| Dimension | `wi-web-kit/recon-guard` | Arcjet (`@arcjet/*`) |
| --- | --- | --- |
| Primary focus | Authenticated post-login recon traps (GraphQL introspection, honeypots, IDOR/enum probing) + account session revocation | Edge WAF, bot fingerprinting, IP/email shield, general rate limiting |
| Runtime dependencies | Zero (pure Web Standard APIs; brings your own KV/Upstash/Memory) | External SaaS control plane + WASM/SDK dependency |
| Shadow & live tuning | Built-in `monitor` mode + self-hosted Read / Try / Tune admin panel & 1-click unsuspend | Managed cloud dashboard |
| Best pairing | Complement Arcjet/Cloudflare WAF at the authenticated session layer where real user accounts probe internal APIs | Perimeter filtering before traffic hits authenticated handlers |

```ts
import {
  KvReconRiskStore,
  createReconGuard,
  createReconGuardAdminHandlers,
  renderReconGuardObservabilityHtml,
} from "wi-web-kit/recon-guard";

const guard = createReconGuard({
  store: new KvReconRiskStore(env.SECURITY_KV),
  mode: "enforce",
  allowLocalhost: true,
  appealUrl: "https://app.example.com/support/appeal",
  onSuspend: async ({ actorId }) => {
    await auth.api.revokeUserSessions({ body: { userId: actorId } });
  },
});

// In your authenticated API handler:
const { response } = await guard.guardRequest(request, { actorId: session.userId });
if (response) return response;

// Mount live admin observability in 5 lines:
export const adminRecon = createReconGuardAdminHandlers({
  guard,
  authorizeAdmin: (req) => verifyAdminSession(req),
  onUnsuspend: async ({ actorId }) => clearDbSuspensionFlag(actorId),
});
// GET /admin/recon-ui -> new Response(renderReconGuardObservabilityHtml({ apiBaseUrl: "/api/admin/recon-guard" }), { headers: { "Content-Type": "text/html; charset=utf-8" } })
```

### 3. `wi-web-kit/turnstile`

Single-script Cloudflare Turnstile invisible challenge loader and token fetcher with graceful degradation on local dev (`localhost` / `127.0.0.1`) or when `siteKey` is unconfigured.

```ts
import { configureTurnstile, acquireTurnstileToken } from "wi-web-kit/turnstile";

configureTurnstile(import.meta.env.VITE_TURNSTILE_SITE_KEY, true);
const token = await acquireTurnstileToken();
```

### 4. `wi-web-kit/url-state`

Generic bidirectional URL query state synchronization preserving existing `history.state` on `pushState`/`replaceState`, with `popstate` subscriptions and declarative parameter codecs.

```ts
import {
  createSchemaUrlCodec,
  createUrlStateSync,
  paramEnum,
  paramNumber,
} from "wi-web-kit/url-state";

const codec = createSchemaUrlCodec({
  view: paramEnum(["compare", "original"] as const, "compare"),
  theme: paramEnum(["light", "dark"] as const, "light"),
  strength: paramNumber(0.65, { min: 0.1, max: 1, decimals: 2 }),
});

export const urlState = createUrlStateSync(codec);
```

### 5. `wi-web-kit/diagnostics`

Minimalist, translucent light/dark `<DiagnosticsSheet />` modal component for displaying active models, running live `/health` + `/api/models/probe` checks, and unlocking admin `/api/config` updates with read-after-write verification.

```tsx
import { DiagnosticsSheet } from "wi-web-kit/diagnostics";

<DiagnosticsSheet
  open={open}
  onClose={() => setOpen(false)}
  apiBaseUrl="https://api.example.com"
  theme="light"
  models={[
    { label: "视觉模型", kind: "vision", model: "vision-primary" },
    { label: "图像模型", kind: "image", model: "image-primary" },
  ]}
/>
```

### 6. `wi-web-kit/i18n` & `wi-i18n-audit`

Zero-dependency i18next v4 JSON runtime (`{{var}}` interpolation, native `Intl.PluralRules` plural suffixes, `sanitizeLocalizedHtml`, declarative `data-i18n*` DOM binding, `[data-lang-switcher]` listbox controller, bidirectional `?lang=` + `popstate` URL sync preserving `history.state`, optional `cookieName` sync for SSR/FastAPI/Better Auth, `window.__WI_I18N__` diagnostics snapshot, and `?i18n_debug=1` floating HUD) plus two zero-relative-import browser bundles:
- `lib/i18n-standalone.js` (ESM for static module scripts)
- `lib/i18n-standalone.iife.js` (IIFE exposing `window.WiI18n` with `createI18n`, `initI18n`, `t`, `tHtml`, etc. for classic `<script defer>` pages, `<= 7.0 KB` gzipped)

```ts
import { createI18n } from "wi-web-kit/i18n";

export const i18n = createI18n({
  locales: [
    { id: "en", bcp47: "en-US", nativeLabel: "English", shortLabel: "EN" },
    { id: "zh", bcp47: "zh-CN", nativeLabel: "简体中文", shortLabel: "中文" },
  ],
  defaultLocale: "en",
  namespaces: ["common", "home"],
  loadPath: "/locales/{{lng}}/{{ns}}.json?v=1.0.0",
  cookieName: "dr_lang", // optional: syncs document.cookie (Path=/; Max-Age=31536000; SameSite=Lax)
});
await i18n.init();
```

Deterministic parity, placeholder, HTML safety, untranslated leak, hardcoded-CJK burn-down, and HTML/JS/Python reference audit CLI (`wi-web-kit/i18n-audit` / `wi-i18n-audit`):

```bash
wi-i18n-audit \
  --locales-dir public/locales \
  --base en \
  --locales en,zh,es,fr,ja,ko \
  --namespaces common,home,portal,brand,legal \
  --scan-html "public/**/*.html" \
  --scan-js "public/assets/*.js" \
  --scan-py restorer \
  --ban-hardcoded-cjk restorer/static \
  --write-manifest public/locales/manifest.json \
  --json --strict
```

The audit also compares inline base-locale copy with the base catalog. On the
base locale the runtime may never fetch a catalog, so the text already in the
HTML (`data-i18n`, `data-i18n-html`, `data-i18n-attr`) and every literal
`defaultValue` passed to `t()`/`tHtml()` is what those visitors read. Rules
`html_default_drift` and `default_value_drift` fail when that copy differs from
the catalog; the summary line prints how many inline defaults were graded.
`--no-check-defaults` turns the check off.

### 7. `wi-asset-stamp`

Content-hash cache busting for static sites that serve `/assets/*` as
`immutable` (read from `<root>/_headers`). Every reference gets
`?v=<sha256[0..10]>` of the file it points to, references inside JS/CSS are
followed until nothing changes, and `--const NAME=GLOB@FILE` keeps a version
constant equal to the combined hash of files fetched by URL at runtime (for
example locale catalogs).

```bash
wi-asset-stamp --root public --const 'LOCALE_ASSET_VERSION=public/locales/**/*.json@public/assets/app-i18n.js'
wi-asset-stamp --root public --check   # exit 1 when any stamp is stale; use in tests
```

Exit codes: `0` pass or stamped, `1` stale/unversioned references or missing
targets, `2` no references found or a reference cycle.

### 8. `wi-enum-audit` (enum single source)

An option list (categories, plans, regions, statuses) lives in server code and then gets copied by hand into `<select>`s, checkboxes, client arrays, label maps and every locale catalog. Each copy drifts on its own, and copy such as "coming soon" or "six categories" goes stale while the data moves on. `wi-enum-audit` reads the enum from its source (an ESM export or a JSON path) and grades every declared copy against it. It also bans static availability copy that should be derived from data.

```bash
wi-enum-audit --cwd .            # reads ./enum-audit.config.json; exit 0 PASS, 1 FAIL, 2 INCONCLUSIVE
wi-enum-audit --json             # machine-readable report (surfaces, missing/extra, banned hits)
```

```json
{
  "enums": [{
    "name": "categories",
    "source": { "module": "functions/api/_lib/categories.js", "export": "CATEGORY_KEYS" },
    "subsets": { "featured": { "module": "functions/api/_lib/categories.js", "export": "FEATURED_CATEGORY_KEYS" } },
    "surfaces": [
      { "kind": "html-select", "files": "public/**/*.html", "name": "category" },
      { "kind": "html-checkboxes", "files": "public/**/*.html", "name": "categories" },
      { "kind": "html-attr", "files": "public/index.html", "attr": "data-category-tab", "expect": ["all", "@featured"] },
      { "kind": "js-array", "file": "public/assets/app.js", "variable": "VALID_CATEGORIES", "expect": ["all", "@all"] },
      { "kind": "js-object-keys", "file": "public/assets/live-drops.js", "variable": "CATEGORY_LABELS" },
      { "kind": "locale-keys", "localesDir": "public/locales", "namespace": "common", "keys": ["categories.{key}", "categories.short_{key}"] }
    ]
  }],
  "bannedCopy": {
    "files": "public/**/*.{html,js,json,txt}",
    "exclude": ["public/assets/vendor/**"],
    "rules": [{ "id": "coming-soon", "regex": "coming soon|opening soon", "flags": "i", "reason": "derive availability from data" }]
  }
}
```

- `expect` defaults to the full source list in order; `"@all"` and `"@<subset>"` expand inside a list with literals.
- Checkboxes are graded per `<form>`; every `<select name>` is graded on its own.
- Label maps are read at the top level only (nested `{ defaultValue }` objects and comments are ignored).
- A surface that matches nothing, a missing source or a missing config is INCONCLUSIVE, never PASS. Every run prints how many surfaces and files it graded.
- `lint-map-gate` (layer `ui-design-perf`) runs it automatically when `enum-audit.config.json` exists; `wi-enum-audit` must be on PATH (`npm run build && ln -sf "$PWD/lib/enum-audit-cli.js" ~/.local/bin/wi-enum-audit`).

## Development

```bash
npm run typecheck
npm test
npm run build
```

## Agent 接入与分布式共建

Agent接入后可自行推理, 也可以完善和提交回改进。

- **自主推理与执行**：Agent 接入本仓库后，可通过 `--help`、结构化输出或内置诊断命令自行推理调用链路与参数契约，无需人工逐步拆解。
- **分布式改进与回馈**：当在实际使用中由 Agent 扩展了新适配器、修复了边界问题或优化了工作流，欢迎直接让 Agent 运行测试套件并通过 `gh pr create` 提交改进，共同演进本仓库。

## License

MIT
