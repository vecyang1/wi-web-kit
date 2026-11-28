# Changelog

## 0.1.0 - 2026-11-28

- Initial release of `wi-web-kit` with 5 tree-shakeable ESM + `.d.ts` sub-entrypoints:
  - `wi-web-kit/telemetry` (`createTelemetryClient`, `wiSentryDsnGuard`, `parseSentryDsn`, `sanitizeTelemetryAttributes`)
  - `wi-web-kit/pages-telemetry` (`createHyperdxTelemetryHandler`)
  - `wi-web-kit/turnstile` (`createTurnstileClient`, `configureTurnstile`, `isTurnstileActive`, `loadTurnstileScript`, `acquireTurnstileToken`)
  - `wi-web-kit/url-state` (`createUrlStateSync`, `createSchemaUrlCodec`, `paramEnum`, `paramString`, `paramNumber`, `paramBoolean`, `paramStringList`, `writeSearchParams`, `subscribePopState`)
  - `wi-web-kit/diagnostics` (`DiagnosticsSheet`)
- Prebuilt `lib/` ESM + `.d.ts` artifacts shipped in-repo with zero runtime dependencies for zero-friction Cloudflare Pages GitHub installs.
