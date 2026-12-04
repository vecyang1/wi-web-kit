#!/usr/bin/env node
import { auditI18n } from "./i18n-audit.js";
function printHelp() {
    process.stdout.write(`wi-i18n-audit — Deterministic i18next v4 JSON parity, placeholder, HTML safety & code reference auditor

Usage:
  wi-i18n-audit --locales-dir <dir> [options]

Options:
  --locales-dir <dir>        Root directory containing <locale>/<namespace>.json (required)
  --base <locale>            Base locale id (default: en)
  --locales <a,b,c>          Comma-separated locales to verify (default: auto-discover)
  --namespaces <a,b,c>       Comma-separated namespaces to verify (default: auto-discover)
  --scan-html <dir|glob>     HTML dir/glob(s) to scan for data-i18n* keys (repeatable or comma-separated)
  --scan-js <dir|glob>       JS/TS dir/glob(s) to scan for t()/tHtml() keys (repeatable or comma-separated)
  --scan-py <dir|glob>       Python dir/glob(s) to scan for t()/localize()/translate() keys
  --ban-hardcoded-cjk <path> Fail if migrated HTML/JS/TS/Python dir/glob(s) contain hardcoded CJK strings
  --allow-cjk <glob>         Relative path glob(s) exempt from --ban-hardcoded-cjk (for burn-down)
  --allow-identical <list>   Comma-separated strings allowed to stay identical to base
  --write-manifest <path>    Write coverage manifest JSON for UI observability
  --cwd <dir>                Working directory for relative paths (default: process.cwd())
  --json                     Output machine-readable JSON report
  --strict                   Fail on warnings as well as errors
  --no-check-defaults        Skip comparing inline HTML/JS base-locale copy with the base catalog
  -h, --help                 Show this help message

Exit codes:
  0  PASS (0 violations)
  1  FAIL (parity, placeholder, HTML safety, empty, or reference violations)
  2  INCONCLUSIVE (missing directory, missing base locale, or invalid arguments)
`);
}
function splitList(raw) {
    return raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
}
export function runI18nAuditCli(argv) {
    let localesDir = "";
    let baseLocale = "en";
    let locales;
    let namespaces;
    const scanHtml = [];
    const scanJs = [];
    const scanPy = [];
    const banHardcodedCjk = [];
    const allowCjkPaths = [];
    const allowIdentical = [];
    let writeManifest;
    let cwd = process.cwd();
    let asJson = false;
    let strict = false;
    let checkDefaults = true;
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === "-h" || arg === "--help") {
            printHelp();
            return 0;
        }
        else if (arg === "--json") {
            asJson = true;
        }
        else if (arg === "--strict") {
            strict = true;
        }
        else if (arg === "--no-check-defaults") {
            checkDefaults = false;
        }
        else if (arg === "--locales-dir" && argv[i + 1]) {
            localesDir = argv[++i];
        }
        else if (arg === "--base" && argv[i + 1]) {
            baseLocale = argv[++i];
        }
        else if (arg === "--locales" && argv[i + 1]) {
            locales = splitList(argv[++i]);
        }
        else if (arg === "--namespaces" && argv[i + 1]) {
            namespaces = splitList(argv[++i]);
        }
        else if (arg === "--scan-html" && argv[i + 1]) {
            scanHtml.push(...splitList(argv[++i]));
        }
        else if (arg === "--scan-js" && argv[i + 1]) {
            scanJs.push(...splitList(argv[++i]));
        }
        else if (arg === "--scan-py" && argv[i + 1]) {
            scanPy.push(...splitList(argv[++i]));
        }
        else if (arg === "--ban-hardcoded-cjk" && argv[i + 1]) {
            banHardcodedCjk.push(...splitList(argv[++i]));
        }
        else if (arg === "--allow-cjk" && argv[i + 1]) {
            allowCjkPaths.push(...splitList(argv[++i]));
        }
        else if (arg === "--allow-identical" && argv[i + 1]) {
            allowIdentical.push(...splitList(argv[++i]));
        }
        else if (arg === "--write-manifest" && argv[i + 1]) {
            writeManifest = argv[++i];
        }
        else if (arg === "--cwd" && argv[i + 1]) {
            cwd = argv[++i];
        }
        else {
            process.stderr.write(`Unknown or incomplete option: ${arg}\n`);
            return 2;
        }
    }
    if (!localesDir) {
        process.stderr.write("Missing required option: --locales-dir <dir>\n");
        return 2;
    }
    const result = auditI18n({
        localesDir,
        baseLocale,
        locales,
        namespaces,
        cwd,
        scanHtml,
        scanJs,
        scanPy,
        banHardcodedCjk,
        allowCjkPaths,
        allowIdentical,
        writeManifest,
        strict,
        checkDefaults,
    });
    if (asJson) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    }
    else {
        process.stdout.write(`wi-i18n-audit: ${result.status} (${result.locales.length} locales, ${result.namespaces.length} namespaces, ${result.errorCount} errors, ${result.warningCount} warnings, ${result.defaultsGraded} inline defaults graded)\n`);
        if (result.manifest) {
            for (const [loc, rep] of Object.entries(result.manifest.locales)) {
                process.stdout.write(`  - ${loc} (${rep.bcp47}): ${rep.total_keys} keys, ${rep.coverage_pct}% coverage, missing=${rep.missing}, extra=${rep.extra}, placeholders=${rep.placeholder_errors}\n`);
            }
        }
        for (const f of result.findings.slice(0, 40)) {
            process.stdout.write(`  [${f.severity.toUpperCase()}] (${f.rule}) ${f.message}\n`);
        }
    }
    return result.exitCode;
}
const isDirectRun = typeof process !== "undefined" &&
    process.argv[1] &&
    (process.argv[1].endsWith("i18n-audit-cli.js") || process.argv[1].endsWith("wi-i18n-audit"));
if (isDirectRun) {
    const code = runI18nAuditCli(process.argv.slice(2));
    process.exit(code);
}
