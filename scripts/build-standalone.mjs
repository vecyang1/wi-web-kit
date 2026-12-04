#!/usr/bin/env node
/**
 * Builds standalone zero-relative-import browser bundles from `src/i18n.ts`:
 * - `lib/i18n-standalone.js` (ESM for static sites / module scripts)
 * - `lib/i18n-standalone.iife.js` (IIFE exposing `window.WiI18n` for classic `<script defer>`, <= 7.0 KB gzipped)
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

for (const name of ["i18n-audit-cli.js", "asset-stamp-cli.js", "enum-audit-cli.js"]) {
  const cliFile = path.join(rootDir, "lib", name);
  if (fs.existsSync(cliFile)) {
    fs.chmodSync(cliFile, 0o755);
  }
}
