#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { auditEnums, formatEnumAudit } from "./enum-audit.js";
const HELP = `wi-enum-audit — keep every copy of an enum (HTML options, client arrays, label maps,
locale keys) in step with its source, and ban static availability copy.

Usage:
  wi-enum-audit [--config enum-audit.config.json] [--cwd <dir>] [--json]

The config lists enums (source module export or JSON path, plus surfaces) and optional
bannedCopy rules. See README "Enum audit" for the format.

Exit codes:
  0  PASS
  1  FAIL (a surface drifted, or banned copy found)
  2  INCONCLUSIVE (missing config/source, or a surface matched nothing)
`;
export async function runEnumAuditCli(argv) {
    let configPath = "enum-audit.config.json";
    let cwd = process.cwd();
    let asJson = false;
    for (let i = 0; i < argv.length; i += 1) {
        const a = argv[i];
        if (a === "-h" || a === "--help") {
            process.stdout.write(HELP);
            return 0;
        }
        else if (a === "--json")
            asJson = true;
        else if (a === "--config")
            configPath = argv[++i] ?? "";
        else if (a === "--cwd")
            cwd = argv[++i] ?? cwd;
        else {
            process.stderr.write(`wi-enum-audit: unknown argument ${a}\n`);
            return 2;
        }
    }
    const file = path.resolve(cwd, configPath);
    if (!fs.existsSync(file)) {
        process.stderr.write(`wi-enum-audit: INCONCLUSIVE, config not found: ${file}\n`);
        return 2;
    }
    let config;
    try {
        config = JSON.parse(fs.readFileSync(file, "utf8"));
    }
    catch (err) {
        process.stderr.write(`wi-enum-audit: INCONCLUSIVE, invalid JSON in ${file}: ${err.message}\n`);
        return 2;
    }
    const result = await auditEnums(config, { cwd });
    process.stdout.write((asJson ? JSON.stringify(result, null, 2) : formatEnumAudit(result)) + "\n");
    return result.exitCode;
}
const invokedDirectly = (() => {
    try {
        return fs.realpathSync(process.argv[1] ?? "") === fs.realpathSync(new URL(import.meta.url).pathname);
    }
    catch {
        return false;
    }
})();
if (invokedDirectly) {
    runEnumAuditCli(process.argv.slice(2)).then((code) => process.exit(code));
}
