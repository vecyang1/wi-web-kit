#!/usr/bin/env node
/**
 * Builds standalone zero-relative-import bundles:
 * - `lib/i18n-standalone.js` (ESM for static sites / module scripts)
 * - `lib/i18n-standalone.iife.js` (IIFE exposing `window.WiI18n` for classic `<script defer>`, <= 7.0 KB gzipped)
 * - `lib/request-logs-standalone.js` (platform-neutral ESM from `src/request-logs.ts` for vendoring into
 *   zero-bundler Cloudflare Pages Functions)
 * Also ensures CLI entrypoints in `lib/` remain executable.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const MAX_IIFE_GZIP_BYTES = 7 * 1024;
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const entryFile = path.join(rootDir, "src", "i18n.ts");
const esmOutFile = path.join(rootDir, "lib", "i18n-standalone.js");
const iifeOutFile = path.join(rootDir, "lib", "i18n-standalone.iife.js");
const requestLogsEntryFile = path.join(rootDir, "src", "request-logs.ts");
const requestLogsOutFile = path.join(rootDir, "lib", "request-logs-standalone.js");
const pkgVersion = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8")).version;

const sharedOptions = {
  entryPoints: [entryFile],
  bundle: true,
  platform: "browser",
  target: ["es2022"],
  minify: true,
  sourcemap: false,
  legalComments: "none",
};

await build({
  ...sharedOptions,
  outfile: esmOutFile,
  format: "esm",
});

await build({
  ...sharedOptions,
  outfile: iifeOutFile,
  format: "iife",
  globalName: "WiI18n",
  footer: {
    js: 'if(typeof globalThis!=="undefined"){globalThis.WiI18n=WiI18n;}',
  },
});

for (const [label, filePath] of [
  ["lib/i18n-standalone.js", esmOutFile],
  ["lib/i18n-standalone.iife.js", iifeOutFile],
]) {
  const raw = fs.readFileSync(filePath);
  const gz = zlib.gzipSync(raw, { level: 9 });
  console.log(`Built ${label}: raw=${raw.byteLength} B, gzip=${gz.byteLength} B`);
  if (filePath === iifeOutFile && gz.byteLength > MAX_IIFE_GZIP_BYTES) {
    throw new Error(
      `${label} gzip size ${gz.byteLength} B exceeds hard budget ${MAX_IIFE_GZIP_BYTES} B (7.0 KB)`,
    );
  }
}

await build({
  entryPoints: [requestLogsEntryFile],
  outfile: requestLogsOutFile,
  bundle: true,
  platform: "neutral",
  format: "esm",
  target: ["es2022"],
  minify: false,
  sourcemap: false,
  legalComments: "none",
  banner: {
    js: `// wi-web-kit/request-logs standalone bundle v${pkgVersion} — DO NOT EDIT MANUALLY`,
  },
});
{
  const raw = fs.readFileSync(requestLogsOutFile);
  if (/^\s*import\s|from\s+["']\.{1,2}\//m.test(raw.toString("utf8"))) {
    throw new Error("lib/request-logs-standalone.js must not contain imports");
  }
  const gz = zlib.gzipSync(raw, { level: 9 });
  console.log(`Built lib/request-logs-standalone.js: raw=${raw.byteLength} B, gzip=${gz.byteLength} B`);
}

for (const name of ["i18n-audit-cli.js", "asset-stamp-cli.js", "enum-audit-cli.js"]) {
  const cliFile = path.join(rootDir, "lib", name);
  if (fs.existsSync(cliFile)) {
    fs.chmodSync(cliFile, 0o755);
  }
}
