#!/usr/bin/env node
import { stampAssets } from "./asset-stamp.js";
function printHelp() {
    process.stdout.write(`wi-asset-stamp — content-hash ?v= stamps for immutable static assets

Usage:
  wi-asset-stamp --root <dir> [--check] [options]

Options:
  --root <dir>               Web root (maps "/x" to "<dir>/x")
  --check                    Report stale or missing stamps without writing (exit 1 if any)
  --prefix <path>            Immutable URL prefix (repeatable). Default: read from <root>/_headers, else /assets/
  --const NAME=GLOB@FILE     Keep NAME = "<hash>" in FILE equal to the combined hash of GLOB (repeatable)
  --hash-length <n>          Hex characters of SHA-256 to keep (default 10)
  --cwd <dir>                Working directory for relative paths (default: process.cwd())
  --json                     Machine-readable report
  -h, --help                 Show this help

Exit codes:
  0  PASS (check) or STAMPED (write)
  1  FAIL: stale/unversioned references or missing targets
  2  INCONCLUSIVE: no root, no references found, or no fixed point
`);
}
export function runAssetStampCli(argv) {
    let root = "";
    let cwd;
    let check = false;
    let asJson = false;
    let hashLength;
    const prefixes = [];
    const consts = [];
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === "-h" || arg === "--help") {
            printHelp();
            return 0;
        }
        else if (arg === "--check")
            check = true;
        else if (arg === "--json")
            asJson = true;
        else if (arg === "--root" && argv[i + 1])
            root = argv[++i];
        else if (arg === "--cwd" && argv[i + 1])
            cwd = argv[++i];
        else if (arg === "--prefix" && argv[i + 1])
            prefixes.push(argv[++i]);
        else if (arg === "--hash-length" && argv[i + 1])
            hashLength = Number(argv[++i]);
        else if (arg === "--const" && argv[i + 1]) {
            const spec = argv[++i];
            const m = /^([A-Za-z_$][A-Za-z0-9_$]*)=(.+)@(.+)$/.exec(spec);
            if (!m) {
                process.stderr.write(`wi-asset-stamp: invalid --const "${spec}" (expected NAME=GLOB@FILE)\n`);
                return 2;
            }
            consts.push({ name: m[1], glob: m[2], file: m[3] });
        }
        else {
            process.stderr.write(`wi-asset-stamp: unknown argument "${arg}"\n`);
            return 2;
        }
    }
    if (!root) {
        process.stderr.write("wi-asset-stamp: --root is required\n");
        return 2;
    }
    const result = stampAssets({
        root,
        cwd,
        write: !check,
        immutablePrefixes: prefixes.length ? prefixes : undefined,
        derivedConstants: consts,
        hashLength,
    });
    if (asJson) {
        process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    }
    else {
        process.stdout.write(`wi-asset-stamp: ${result.status} (${result.referencesGraded} references, ${result.constantsGraded} constants graded in ${result.filesScanned} files; prefixes ${result.immutablePrefixes.join(", ") || "-"}; ${result.changes.length} ${check ? "stale" : "updated"})\n`);
        if (result.message)
            process.stdout.write(`  ${result.message}\n`);
        for (const c of result.changes.slice(0, 60)) {
            process.stdout.write(`  [${c.kind}] ${c.file}: ${c.target} ${c.from ?? "(none)"} -> ${c.to}\n`);
        }
        for (const mt of result.missingTargets.slice(0, 20)) {
            process.stdout.write(`  [missing] ${mt.file}: ${mt.target}\n`);
        }
    }
    return result.exitCode;
}
const isDirectRun = typeof process !== "undefined" &&
    process.argv[1] &&
    (process.argv[1].endsWith("asset-stamp-cli.js") || process.argv[1].endsWith("wi-asset-stamp"));
if (isDirectRun) {
    process.exit(runAssetStampCli(process.argv.slice(2)));
}
