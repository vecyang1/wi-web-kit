#!/usr/bin/env node
/**
 * Builds `lib/i18n-standalone.js` (zero relative imports, minified browser ESM <= 3.5 KB gzipped)
 * using esbuild bundled with Vite, and marks `lib/i18n-audit-cli.js` executable.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const entryFile = path.join(rootDir, "src", "i18n.ts");
const outFile = path.join(rootDir, "lib", "i18n-standalone.js");
const cliFile = path.join(rootDir, "lib", "i18n-audit-cli.js");

await build({
  entryPoints: [entryFile],
  outfile: outFile,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2022"],
  minify: true,
  sourcemap: false,
  legalComments: "none",
});

const raw = fs.readFileSync(outFile);
const gz = zlib.gzipSync(raw, { level: 9 });
console.log(
  `Built lib/i18n-standalone.js: raw=${raw.byteLength} B, gzip=${gz.byteLength} B`
);

if (fs.existsSync(cliFile)) {
  fs.chmodSync(cliFile, 0o755);
}
