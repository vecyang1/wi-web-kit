/**
 * wi-web-kit/enum-audit — keep every copy of an enum in step with its source.
 *
 * An app's option list (categories, plans, regions, statuses) usually lives in
 * server code, then gets repeated by hand in HTML `<select>`/checkboxes, client
 * arrays, label maps and every locale catalog. Each copy drifts silently: an
 * option the server accepts is missing from a form, a label exists in English
 * only, or copy keeps promising "coming soon" for something already open.
 * Measured 2026-11-30 on a production static site: five separate category lists,
 * and a homepage that called five open niches "coming soon".
 *
 * This module reads the enum from its source module (an ESM export) or a JSON
 * file and grades each declared surface against it. It also scans served files
 * for banned copy (static availability claims that must be derived from data).
 *
 * Every surface reports how many subjects it graded; a surface that matched
 * nothing is INCONCLUSIVE, never PASS.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const toList = (v) => v === undefined ? [] : typeof v === "string" ? [v] : [...v];
function globToRegex(pattern) {
    let re = "";
    for (let i = 0; i < pattern.length; i += 1) {
        const c = pattern[i];
        if (c === "*" && pattern[i + 1] === "*") {
            re += pattern[i + 2] === "/" ? "(?:.*/)?" : ".*";
            i += pattern[i + 2] === "/" ? 2 : 1;
        }
        else if (c === "*")
            re += "[^/]*";
        else if (c === "?")
            re += "[^/]";
        else if (c === "{") {
            const end = pattern.indexOf("}", i);
            re += "(?:" + pattern.slice(i + 1, end).split(",").map((s) => s.replace(/[.+^$()|[\]\\]/g, "\\$&")).join("|") + ")";
            i = end;
        }
        else
            re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
    }
    return new RegExp("^" + re + "$");
}
function listFiles(cwd, patterns, exclude = []) {
    const inc = patterns.map(globToRegex);
    const exc = exclude.map(globToRegex);
    const out = [];
    const walk = (dir) => {
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const e of entries) {
            if (e.name === "node_modules" || e.name === ".git")
                continue;
            const full = path.join(dir, e.name);
            if (e.isDirectory())
                walk(full);
            else {
                const rel = path.relative(cwd, full).split(path.sep).join("/");
                if (inc.some((r) => r.test(rel)) && !exc.some((r) => r.test(rel)))
                    out.push(rel);
            }
        }
    };
    walk(cwd);
    return out.sort();
}
/**
 * Load the project's own module with Node's loader. A bundler-managed `import()` (vitest,
 * esbuild) rewrites the specifier and cannot reach files outside its root, which made the
 * same audit INCONCLUSIVE under a test runner while it passed from the CLI.
 */
const nativeImport = new Function("specifier", "return import(specifier)");
async function loadSource(cwd, src, label) {
    let value;
    if (src.module) {
        const mod = (await nativeImport(pathToFileURL(path.resolve(cwd, src.module)).href));
        value = mod[src.export ?? "default"];
    }
    else if (src.json) {
        value = JSON.parse(fs.readFileSync(path.resolve(cwd, src.json), "utf8"));
        for (const part of (src.path ?? "").split(".").filter(Boolean))
            value = value?.[part];
    }
    if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === "string")) {
        throw new Error(`${label}: source is not a non-empty string array`);
    }
    return value;
}
function expand(exp, all, subsets) {
    if (exp === undefined || exp === "all")
        return all;
    const out = [];
    for (const token of exp) {
        if (token === "@all")
            out.push(...all);
        else if (token.startsWith("@")) {
            const s = subsets[token.slice(1)];
            if (!s)
                throw new Error(`unknown subset ${token}`);
            out.push(...s);
        }
        else
            out.push(token);
    }
    return out;
}
const attrValue = (tag, name) => {
    const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i"));
    return m ? (m[2] ?? m[3] ?? "") : null;
};
/** Split HTML into scopes: each <form> block, then the remainder of the file. */
function htmlScopes(html) {
    const scopes = [];
    const rest = html.replace(/<form\b[^>]*>[\s\S]*?<\/form>/gi, (block) => {
        const open = block.match(/^<form\b[^>]*>/i)?.[0] ?? "";
        scopes.push({ label: "form#" + (attrValue(open, "id") ?? scopes.length), text: block });
        return "";
    });
    scopes.push({ label: "page", text: rest });
    return scopes;
}
function gradeHtml(cwd, s) {
    const subjects = [];
    for (const file of listFiles(cwd, toList(s.files))) {
        const html = fs.readFileSync(path.join(cwd, file), "utf8");
        if (s.kind === "html-select") {
            for (const m of html.matchAll(/<select\b[^>]*>[\s\S]*?<\/select>/gi)) {
                const open = m[0].match(/^<select\b[^>]*>/i)?.[0] ?? "";
                if (attrValue(open, "name") !== s.name)
                    continue;
                const values = [...m[0].matchAll(/<option\b[^>]*>/gi)].map((o) => attrValue(o[0], "value") ?? "").filter(Boolean);
                subjects.push({ where: `${file}#${attrValue(open, "id") ?? "select[name=" + s.name + "]"}`, actual: values });
            }
        }
        else if (s.kind === "html-checkboxes") {
            for (const scope of htmlScopes(html)) {
                const values = [...scope.text.matchAll(/<input\b[^>]*>/gi)]
                    .map((t) => t[0])
                    .filter((t) => /type\s*=\s*["']?checkbox/i.test(t) && attrValue(t, "name") === s.name)
                    .map((t) => attrValue(t, "value") ?? "");
                if (values.length)
                    subjects.push({ where: `${file}#${scope.label}`, actual: values });
            }
        }
        else {
            const values = [...html.matchAll(new RegExp(`\\s${s.attr}\\s*=\\s*"([^"]*)"`, "g"))].map((m) => m[1]);
            if (values.length)
                subjects.push({ where: `${file}[${s.attr}]`, actual: values });
        }
    }
    return subjects;
}
/** Split the inside of an array/object literal into its top-level entries (strings, comments and nesting aware). */
function topLevelEntries(body) {
    const out = [];
    let depth = 0;
    let cur = "";
    for (let i = 0; i < body.length; i += 1) {
        const c = body[i];
        if (c === "/" && body[i + 1] === "/") {
            const nl = body.indexOf("\n", i);
            i = nl === -1 ? body.length : nl - 1;
            continue;
        }
        if (c === "/" && body[i + 1] === "*") {
            const endC = body.indexOf("*/", i + 2);
            i = endC === -1 ? body.length : endC + 1;
            continue;
        }
        if (c === '"' || c === "'" || c === "`") {
            let j = i + 1;
            while (j < body.length && body[j] !== c)
                j += body[j] === "\\" ? 2 : 1;
            cur += body.slice(i, j + 1);
            i = j;
            continue;
        }
        if (c === "(" || c === "[" || c === "{")
            depth += 1;
        else if (c === ")" || c === "]" || c === "}")
            depth -= 1;
        if (c === "," && depth === 0) {
            if (cur.trim())
                out.push(cur.trim());
            cur = "";
        }
        else
            cur += c;
    }
    if (cur.trim())
        out.push(cur.trim());
    return out;
}
function gradeJs(cwd, s) {
    const file = path.join(cwd, s.file);
    if (!fs.existsSync(file))
        return [];
    const src = fs.readFileSync(file, "utf8");
    const decl = new RegExp(`(?:var|let|const)\\s+${s.variable}\\s*=\\s*(?:Object\\.freeze\\(\\s*)?([\\[{])`);
    const m = decl.exec(src);
    if (!m)
        return [];
    const open = m[1];
    const close = open === "[" ? "]" : "}";
    let depth = 0;
    let end = m.index + m[0].length - 1;
    for (let i = end; i < src.length; i += 1) {
        if (src[i] === open)
            depth += 1;
        else if (src[i] === close && --depth === 0) {
            end = i;
            break;
        }
    }
    const entries = topLevelEntries(src.slice(m.index + m[0].length, end));
    const actual = s.kind === "js-array"
        ? entries.map((e) => e.match(/^["'](.*)["']$/s)?.[1]).filter((v) => v !== undefined)
        : entries.map((e) => e.match(/^["']?([A-Za-z_$][\w$-]*)["']?\s*:/)?.[1]).filter((v) => v !== undefined);
    return [{ where: `${s.file}#${s.variable}`, actual }];
}
function gradeLocales(cwd, s, expected) {
    const dir = path.join(cwd, s.localesDir);
    const locales = s.locales ? [...s.locales] : fs.existsSync(dir) ? fs.readdirSync(dir).filter((d) => fs.statSync(path.join(dir, d)).isDirectory()).sort() : [];
    const results = [];
    for (const loc of locales) {
        const file = path.join(dir, loc, `${s.namespace}.json`);
        if (!fs.existsSync(file))
            continue;
        const json = JSON.parse(fs.readFileSync(file, "utf8"));
        const get = (dotted) => dotted.split(".").reduce((o, k) => o?.[k], json);
        const missing = [];
        for (const key of expected) {
            for (const tmpl of s.keys) {
                const k = tmpl.replace(/\{key\}/g, key);
                const v = get(k);
                if (typeof v !== "string" || !v.trim())
                    missing.push(k);
            }
        }
        results.push({
            enum: "",
            kind: "locale-keys",
            where: `${s.localesDir}/${loc}/${s.namespace}.json`,
            expected: expected.flatMap((key) => s.keys.map((t) => t.replace(/\{key\}/g, key))),
            actual: null,
            missing,
            extra: [],
            orderOk: true,
            status: missing.length ? "FAIL" : "PASS",
        });
    }
    return results;
}
function compare(enumName, kind, where, expected, actual) {
    const missing = expected.filter((v) => !actual.includes(v));
    const extra = actual.filter((v) => !expected.includes(v));
    const orderOk = missing.length === 0 && extra.length === 0 && expected.every((v, i) => actual[i] === v) && actual.length === expected.length;
    return { enum: enumName, kind, where, expected, actual, missing, extra, orderOk, status: orderOk ? "PASS" : "FAIL" };
}
function scanBanned(cwd, cfg) {
    const files = listFiles(cwd, toList(cfg.files), toList(cfg.exclude));
    const rules = cfg.rules.map((r) => ({ ...r, re: new RegExp(r.regex, (r.flags ?? "").replace("g", "")) }));
    const hits = [];
    for (const file of files) {
        const lines = fs.readFileSync(path.join(cwd, file), "utf8").split("\n");
        lines.forEach((text, i) => {
            for (const r of rules) {
                const m = text.match(r.re);
                if (m)
                    hits.push({ rule: r.id, file, line: i + 1, match: m[0].slice(0, 80), reason: r.reason });
            }
        });
    }
    return { files: files.length, hits };
}
export async function auditEnums(config, opts = {}) {
    const cwd = path.resolve(opts.cwd ?? process.cwd());
    const surfaces = [];
    const inconclusive = [];
    for (const spec of config.enums ?? []) {
        let all;
        const subsets = {};
        try {
            all = await loadSource(cwd, spec.source, spec.name);
            for (const [k, v] of Object.entries(spec.subsets ?? {}))
                subsets[k] = await loadSource(cwd, v, `${spec.name}@${k}`);
        }
        catch (err) {
            inconclusive.push(String(err.message));
            continue;
        }
        for (const s of spec.surfaces) {
            const expected = expand(s.expect, all, subsets);
            if (s.kind === "locale-keys") {
                const r = gradeLocales(cwd, s, expected).map((x) => ({ ...x, enum: spec.name }));
                if (!r.length)
                    inconclusive.push(`${spec.name}: locale-keys ${s.localesDir} ${s.namespace} matched no catalogs`);
                surfaces.push(...r);
                continue;
            }
            const subjects = s.kind === "js-array" || s.kind === "js-object-keys" ? gradeJs(cwd, s) : gradeHtml(cwd, s);
            if (!subjects.length) {
                inconclusive.push(`${spec.name}: ${s.kind} ${JSON.stringify("file" in s ? s.file : s.files)} matched nothing`);
                continue;
            }
            for (const sub of subjects)
                surfaces.push(compare(spec.name, s.kind, sub.where, expected, sub.actual));
        }
    }
    const banned = config.bannedCopy ? scanBanned(cwd, config.bannedCopy) : { files: 0, hits: [] };
    if (config.bannedCopy && banned.files === 0)
        inconclusive.push("bannedCopy matched no files");
    const failed = surfaces.some((s) => s.status === "FAIL") || banned.hits.length > 0;
    const status = failed ? "FAIL" : inconclusive.length || (!surfaces.length && !config.bannedCopy) ? "INCONCLUSIVE" : "PASS";
    return {
        status,
        exitCode: status === "PASS" ? 0 : status === "FAIL" ? 1 : 2,
        subjectsGraded: surfaces.length,
        surfaces,
        bannedFilesScanned: banned.files,
        bannedHits: banned.hits,
        inconclusive,
    };
}
export function formatEnumAudit(r) {
    const lines = [`wi-enum-audit: ${r.status} (${r.subjectsGraded} surfaces graded, ${r.bannedFilesScanned} files scanned for banned copy)`];
    for (const s of r.surfaces.filter((x) => x.status === "FAIL")) {
        const parts = [s.missing.length ? `missing ${s.missing.join(", ")}` : "", s.extra.length ? `extra ${s.extra.join(", ")}` : "", !s.missing.length && !s.extra.length ? "order differs from source" : ""].filter(Boolean);
        lines.push(`  FAIL ${s.enum} ${s.kind} ${s.where}: ${parts.join("; ")}`);
    }
    for (const h of r.bannedHits)
        lines.push(`  FAIL banned ${h.rule} ${h.file}:${h.line}: "${h.match}"${h.reason ? ` (${h.reason})` : ""}`);
    for (const i of r.inconclusive)
        lines.push(`  INCONCLUSIVE ${i}`);
    return lines.join("\n");
}
