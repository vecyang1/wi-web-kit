# Changelog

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
