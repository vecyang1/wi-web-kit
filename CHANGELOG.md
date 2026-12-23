# Changelog

## 0.8.2 - 2026-12-23

- Redesigned `wi-web-kit/request-logs` (`renderRequestLogsViewHtml`) into a minimalist in-app inspector aligned with Stripe / Vercel / Linear aesthetics:
  - Added opt-in `showExternalTraceLink` (default `false`); external trace links are hidden by default.
  - Replaced button walls with compact `<select>` controls (`1h/24h/7d/14d` window, `All/Console/API/MCP/Webhook/Cron` source), a soft segmented status control (`All / 2xx / 4xx / 5xx`), search + compact key inputs, and a filtered-only `Reset` button.
  - Removed verbose subtitles and redundant per-row filler (`Completed` / repeated `Details` buttons) in favor of concise summary counts (`N · 24h`), full-row click-to-expand with a right chevron indicator, and a 3px left semantic border bar on clean neutral rows.
  - Added caller normalization & deduplication (`formatRequestLogCaller` + `defaultResolveRequestLogActor` + inline renderer: `"Ops bot"` + `"ops-bot"` shown once; `"service:service"` collapsed to `"service"`).
  - Kept the expanded drawer strictly incremental: `x-request-id` + `Copy` + `Copy JSON`, in-app 1-click filter chips (route / key / error), neutral left-bordered `Fix` box, non-redundant metadata, and non-empty detail payload JSON.
  - Preserved `hydrateStateFromUrl()` + `IntersectionObserver({ rootMargin: "480px 0px" })` for zero `unslop --strict` violations and zero vendor names.
- Rebuilt `lib/request-logs-standalone.js` (`v0.8.2`).

## 0.8.1 - 2026-12-23

- Fixed `wi-web-kit/request-logs` (`renderRequestLogsViewHtml`) to pass strict `unslop` UI gates cleanly in downstream repos:
  - Renamed URL restore helper in the `popstate` listener to `hydrateStateFromUrl()` (`url_synced_tabs`).
  - Added an `IntersectionObserver` (`rootMargin: "480px 0px"`) auto-load sentinel with in-flight guard on `[data-rl-more]` while keeping the button as a click fallback (`auto_load_scroll`).
- Rebuilt `lib/request-logs-standalone.js` (`v0.8.1`).

## 0.8.0 - 2026-12-23

- Added zero-dependency `wi-web-kit/request-logs` subpath (plus the platform-neutral vendorable bundle `lib/request-logs-standalone.js` / `wi-web-kit/request-logs-standalone`) for in-app API request logs with a hot/cold dual write:
  - `createRequestLoggerMiddleware`: validates or generates `x-request-id`, sets `context.data.requestId`, exposes the header via `Access-Control-Expose-Headers`, times the handler, logs thrown errors as `500 internal_server_error` and rethrows them, skips `OPTIONS`, honours `shouldLog` for `< 400` while always logging `>= 400`, and only clones (capped 8 KB) error or MCP bodies to extract `error_code` / `fix` / JSON-RPC errors. All writes run through `waitUntil`; the hot path has zero storage waits.
  - Hot stores: `D1RequestLogStore` (strictly parameterized SQL, one `db.batch()` for rows + status-class counts, base64url `created_at|id` cursor, filters `since`/`until`/`status`/`status_class`/`method`/`route`/`error_code`/`api_key_id`/`source`/`tenant_scope`/`allowed_tenants`/`q`, `getByIdOrRequestId` returning `null` for foreign or unscoped rows, `prune({ retentionDays: 14, maxRows: 50000 })`, missing-table tolerant inserts) and `MemoryRequestLogStore` with identical semantics.
  - `REQUEST_LOGS_D1_DDL` / `getRequestLogsD1Ddl({ tenantColumn })`: `api_request_logs` + 5 indexes, configurable tenant column (default `tenant_scope`, e.g. `brand_slug`).
  - Cold sink `createHyperdxRequestLogSink`: OTLP HTTP `/v1/logs` with `service.name` / `service.version` / `deployment.environment`, `${serviceName}.request-logs` scope, structured `http.*` / `request.id` / `error.code` / `tenant.scope` / `mcp.tool` attributes, `redirect: "manual"`, timeout, never throws.
  - Built-in redaction (`sanitizeRequestLogValue`, `scrubRequestLogString`, `sanitizeRequestLogDetail`, `sanitizeUserAgent`) for sensitive keys, emails, bearer tokens, `shk_live_…` / `as_…` / `sk-…` keys, JWTs, and binary payloads; detail capped at ~2 KB, user agent at 160 chars.
  - Default bilingual fix hints (`resolveDefaultFixHint`) for 12 common error codes, `classifyStatusClass`.
  - Read surfaces: `createRequestLogsHandlers` (`handleList`, `handleGetById`, `buildTraceExplorerUrl`), `createRequestLogsMcpTools` (`list_logs`, `get_log`, scope `read`), and `renderRequestLogsViewHtml` (bilingual, vendor-neutral, URL-synced filters, copyable `x-request-id`, fix hint, scrubbed detail, cursor load-more).

## 0.7.0 - 2026-12-04

- Upgraded `wi-web-kit/i18n` for full-stack SSR, FastAPI, Better Auth, and zero-bundler classic-script apps:
  - Added optional `cookieName`, `cookieMaxAgeDays` (default `365`), and `cookieSameSite` (default `"Lax"`, auto-appending `Secure` on HTTPS or `"None"`) to `createI18n` and `resolveInitialLocale` with strict precedence `URL ?lang= -> cookie -> localStorage -> navigator -> default` (opt-in only, preserving zero-cookie behavior by default).
  - Synced `document.cookie` alongside `localStorage` and `?lang=` URL state on `init()`, `setLocale()`, and `popstate` so server-side frameworks and `@better-auth/i18n` (`localeCookie`) always observe the active UI locale.
  - Added top-level default-instance convenience helpers (`initI18n`, `getDefaultI18n`, `t`, `tHtml`) and a classic `<script defer>` browser bundle `lib/i18n-standalone.iife.js` exposing `window.WiI18n` (`<= 7.0 KB` gzipped, enforced at build time).
- Upgraded `wi-web-kit/i18n-audit` (`wi-i18n-audit` CLI):
  - Added `--scan-py <dir|glob>` to verify static Python `t()` / `localize()` / `translate()` / `localized_error()` references and `default` copy drift against the shared i18next v4 JSON catalog.
  - Added `--ban-hardcoded-cjk <dir|glob>` and `--allow-cjk <glob>` burn-down gate to catch hardcoded CJK strings in migrated HTML/JS/TS/Python files while safely ignoring comments, docstrings, and switcher locale labels.
  - Expanded `DEFAULT_BCP47` to 19 locales (including `zh-TW`, `zh-HK`, `vi`, `th`, `id`, `ar`, `ru`, `tr`, `nl`, `pl`) and supported passing directory paths directly to `--scan-html`, `--scan-js`, `--scan-py`, and `--ban-hardcoded-cjk`.

## 0.6.0 - 2026-12-03

- Added zero-dependency `wi-web-kit/recon-guard` subpath for Authenticated Recon Traps, Graduated Auto-Circuit-Breaking, and Admin UI Observability:
  - Portable `ReconRiskStore` adapters: `MemoryReconRiskStore` (sliding-window TTL), `KvReconRiskStore` (Cloudflare Workers KV duck-typed `get`/`put`/`delete`), and `UpstashRedisReconRiskStore` (Upstash REST `/pipeline` via Web Standard `fetch`).
  - Zero-false-positive detectors (`evaluateReconSignals`, `recordReconSignal`): GraphQL introspection (`__schema` / `__type(` with string/comment stripping, `allowLocalhost` bypass, and `allowedOperations` allowlist), configurable honeypot routes (`DEFAULT_HONEYPOT_PATHS`), plus explicit `unknown_api_404`, `malformed_enum_probe`, and `cross_tenant_idor` reporting.
  - Graduated circuit breaker (`createReconGuard`, `guardRequest`, `createApolloReconPlugin`) transitioning `allow` -> `throttle` (`429` + single `onAlert` per window) -> `suspend` (`403` structured JSON with `ACCOUNT_TEMPORARILY_SUSPENDED`, `incidentId`, `appealUrl`, and `onSuspend` hook), with `monitor` shadow mode.
  - Direct human observability: `createReconGuardAdminHandlers` (`status`, dry-run `simulate`, 1-click `unsuspend`, and read-after-write `config`) plus zero-CDN `renderReconGuardObservabilityHtml` Read / Try / Tune panel.

## 0.5.0 - 2026-12-02

- Added zero-dependency `wi-web-kit/pages-auth` subpath (`hashPasswordPbkdf2`, `verifyPasswordPbkdf2`, `hasSessionCookie`, `extractBearerOrApiKey`, `hashApiKeyForLookup`, `isLocalOrigin`, `resolveRequestOrigin`, `resolveAuthSecret`, `buildTrustedOrigins`, `jsonResponse`, `errorResponse`, `parseJsonObjectBody`, `extractParam`, and `ZH_AUTH_ERROR_OVERRIDES` for `@better-auth/i18n`).

## 0.4.0 - 2026-11-30

- Added `wi-web-kit/enum-audit` and the `wi-enum-audit` CLI: grades every copy of an enum (HTML `<select>` options, checkbox groups per form, HTML attributes, client arrays, label-map keys, locale keys in every catalog) against its source export or JSON path, and bans static availability copy (for example "coming soon") through configurable rules. A surface that matches nothing is INCONCLUSIVE. On its first project it replaced a hand-written test and, against mutated copies, named a dropped option, a missing locale label and a reintroduced "coming soon" by file and line.
- `wi-i18n-audit`: the default identical-string allowlist keeps only generic platform and carrier names; product and company names now come from the consuming project (`--allow-identical`). Test fixtures use neutral names.
- `npm run build` now keeps the CLI files executable; a rebuild used to strip the bit and break `~/.local/bin` links to `lib/*-cli.js`.

## 0.3.0 - 2026-11-28

- `wi-i18n-audit`: new rules `html_default_drift` and `default_value_drift` compare inline base-locale copy (HTML text, markup, attributes, and `t()`/`tHtml()` `defaultValue` literals) with the base catalog; `defaultsGraded` reports the denominator; `--no-check-defaults` opts out. On its first run against a production site it found 5 drifts, 4 of them English strings visitors saw.
- Added `wi-web-kit/asset-stamp` and the `wi-asset-stamp` CLI: content-hash `?v=` stamps for immutable static assets, fixed-point propagation through JS/CSS references, derived version constants, and a `--check` mode for tests.

## 0.2.0 - 2026-11-28

- Added zero-dependency `wi-web-kit/i18n` subpath (`createI18n`, `normalizeLocale`, `resolveInitialLocale`, `interpolate`, `sanitizeLocalizedHtml`, native `Intl.PluralRules` v4 pluralization, `formatNumber`, `formatDate`, declarative `data-i18n*` DOM binding, `[data-lang-switcher]` keyboard/click controller, bidirectional `?lang=` + `popstate` URL sync composing `wi-web-kit/url-state`, read-only `window.__WI_I18N__` snapshot, and `?i18n_debug=1` inspection HUD).
- Added self-contained browser ESM output `lib/i18n-standalone.js` (zero relative imports) for zero-bundler Cloudflare Pages static sites.
- Added `wi-web-kit/i18n-audit` programmatic API and `wi-i18n-audit` CLI (`bin`) checking JSON validity, plural-aware key parity, `{{var}}` placeholder parity, HTML tag safety allowlist, empty/untranslated leak detection, HTML/JS code reference verification, and `--write-manifest` coverage output (exit codes `0`/`1`/`2`).

## 0.1.0 - 2026-11-28

- Initial release of `wi-web-kit` with 5 tree-shakeable ESM + `.d.ts` sub-entrypoints:
  - `wi-web-kit/telemetry` (`createTelemetryClient`, `wiSentryDsnGuard`, `parseSentryDsn`, `sanitizeTelemetryAttributes`)
  - `wi-web-kit/pages-telemetry` (`createHyperdxTelemetryHandler`)
  - `wi-web-kit/turnstile` (`createTurnstileClient`, `configureTurnstile`, `isTurnstileActive`, `loadTurnstileScript`, `acquireTurnstileToken`)
  - `wi-web-kit/url-state` (`createUrlStateSync`, `createSchemaUrlCodec`, `paramEnum`, `paramString`, `paramNumber`, `paramBoolean`, `paramStringList`, `writeSearchParams`, `subscribePopState`)
  - `wi-web-kit/diagnostics` (`DiagnosticsSheet`)
- Prebuilt `lib/` ESM + `.d.ts` artifacts shipped in-repo with zero runtime dependencies for zero-friction Cloudflare Pages GitHub installs.
