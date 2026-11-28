/**
 * wi-web-kit/asset-stamp — content-hash cache busting for static sites.
 *
 * Static hosts (Cloudflare Pages `_headers`, Netlify, S3) commonly serve
 * `/assets/*` with `Cache-Control: immutable`. A browser then keeps whatever it
 * fetched for a URL for a year, so the URL must change whenever the bytes do.
 * Hand-bumped `?v=1.2.3` strings drift: two pages reference the same file with
 * different versions, or a file changes and its references do not.
 *
 * This module makes the version a projection of the content:
 *   - every reference to an immutable asset gets `?v=<sha256(content)[0..10]>`;
 *   - referencing files are re-hashed after their own references change, until a
 *     fixed point (a JS module that imports another module changes too);
 *   - optional derived constants (`NAME=glob@file`) carry the combined hash of a
 *     file set that is fetched by URL at runtime (e.g. locale catalogs).
 *
 * `check` mode computes the same result in memory and reports every reference
 * that would change, so a test can fail before a stale asset ships.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
const DEFAULT_SCAN_EXTENSIONS = [".html", ".htm", ".js", ".mjs", ".css"];
const MAX_PASSES = 12;
function sha(content, len) {
    return crypto.createHash("sha256").update(content).digest("hex").slice(0, len);
}
function walk(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory())
            walk(full, out);
        else
            out.push(full);
    }
    return out;
}
/** Read `<root>/_headers` and return the path prefixes whose block sets `immutable`. */
export function readImmutablePrefixes(root) {
    const file = path.join(root, "_headers");
    if (!fs.existsSync(file))
        return [];
    const out = [];
    let current = null;
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
        if (!line.trim() || line.trim().startsWith("#"))
            continue;
        if (!/^\s/.test(line)) {
            current = line.trim();
            continue;
        }
        if (current && /cache-control\s*:.*\bimmutable\b/i.test(line)) {
            const prefix = current.replace(/\*.*$/, "");
            if (prefix.startsWith("/") && prefix.length > 1 && !out.includes(prefix))
                out.push(prefix);
        }
    }
    return out;
}
function globToRegExp(glob) {
    let re = "^";
    for (let i = 0; i < glob.length; i += 1) {
        const ch = glob[i];
        if (ch === "*" && glob[i + 1] === "*") {
            re += ".*";
            i += 1;
            if (glob[i + 1] === "/")
                i += 1;
        }
        else if (ch === "*")
            re += "[^/]*";
        else if (ch === "?")
            re += "[^/]";
        else
            re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    return new RegExp(`${re}$`);
}
function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
export function stampAssets(options) {
    const cwd = path.resolve(options.cwd ?? process.cwd());
    const root = path.resolve(cwd, options.root);
    const hashLength = options.hashLength ?? 10;
    const write = Boolean(options.write);
    const exts = new Set((options.scanExtensions ?? DEFAULT_SCAN_EXTENSIONS).map((e) => e.toLowerCase()));
    const empty = (status, message) => ({
        status,
        exitCode: 2,
        immutablePrefixes: [],
        filesScanned: 0,
        referencesGraded: 0,
        constantsGraded: 0,
        passes: 0,
        changes: [],
        missingTargets: [],
        message,
    });
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
        return empty("INCONCLUSIVE", `root not found: ${root}`);
    }
    const prefixes = [...(options.immutablePrefixes ?? readImmutablePrefixes(root))];
    if (prefixes.length === 0)
        prefixes.push("/assets/");
    const allFiles = walk(root);
    const textFiles = allFiles.filter((f) => exts.has(path.extname(f).toLowerCase()));
    // In-memory view of every text file; binary targets are hashed from disk.
    const contents = new Map();
    for (const f of textFiles)
        contents.set(f, fs.readFileSync(f, "utf8"));
    const original = new Map(contents);
    const changes = [];
    const missing = new Map();
    let constantsGraded = 0;
    // 1. Derived constants (hash of a file set that the runtime fetches by URL).
    for (const dc of options.derivedConstants ?? []) {
        const target = path.resolve(cwd, dc.file);
        const re = globToRegExp(dc.glob.replace(/\\/g, "/"));
        const globDir = dc.glob.replace(/\\/g, "/").split("/").filter((_seg, i, all) => !all.slice(0, i + 1).some((x) => /[*?]/.test(x))).join("/");
        const baseDir = path.resolve(cwd, globDir || ".");
        const members = (fs.existsSync(baseDir) ? walk(baseDir) : [])
            .map((f) => path.relative(cwd, f).replace(/\\/g, "/"))
            .filter((rel) => re.test(rel) && path.resolve(cwd, rel) !== target)
            .sort();
        const h = crypto.createHash("sha256");
        for (const rel of members) {
            h.update(rel);
            h.update("\0");
            h.update(fs.readFileSync(path.resolve(cwd, rel)));
            h.update("\0");
        }
        const value = h.digest("hex").slice(0, hashLength);
        const text = contents.get(target) ?? (fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null);
        if (text === null) {
            missing.set(`${dc.file}|${dc.name}`, { file: dc.file, target: dc.name });
            continue;
        }
        const assign = new RegExp(`(\\b${escapeRe(dc.name)}\\s*=\\s*)(["'])([^"']*)\\2`);
        const m = assign.exec(text);
        if (!m) {
            missing.set(`${dc.file}|${dc.name}`, { file: dc.file, target: dc.name });
            continue;
        }
        constantsGraded += 1;
        if (members.length === 0) {
            missing.set(`${dc.glob}`, { file: dc.file, target: dc.glob });
            continue;
        }
        if (m[3] !== value) {
            changes.push({ file: path.relative(cwd, target), kind: "constant", target: dc.name, from: m[3], to: value });
            contents.set(target, text.replace(assign, `$1$2${value}$2`));
        }
    }
    // 2. References to immutable assets, iterated to a fixed point.
    const prefixAlt = prefixes.map(escapeRe).join("|");
    const refRe = new RegExp(`(^|["'(=\\s,])((?:${prefixAlt})[A-Za-z0-9_./@%-]+\\.[A-Za-z0-9]+)(\\?v=[A-Za-z0-9._-]*)?(?=$|["')\\s,#])`, "g");
    const hashOf = (absPath) => {
        if (contents.has(absPath))
            return sha(contents.get(absPath), hashLength);
        if (fs.existsSync(absPath) && fs.statSync(absPath).isFile())
            return sha(fs.readFileSync(absPath), hashLength);
        return null;
    };
    let passes = 0;
    let referencesGraded = 0;
    // Keyed by file + target + nth occurrence, so offsets shifting between passes do not duplicate entries.
    const finalRefs = new Map();
    for (; passes < MAX_PASSES; passes += 1) {
        let changed = false;
        referencesGraded = 0;
        for (const file of textFiles) {
            const text = contents.get(file);
            const seen = new Map();
            let next = "";
            let last = 0;
            refRe.lastIndex = 0;
            let m;
            while ((m = refRe.exec(text)) !== null) {
                const urlPath = m[2];
                const nth = (seen.get(urlPath) ?? 0) + 1;
                seen.set(urlPath, nth);
                const abs = path.join(root, decodeURIComponent(urlPath));
                if (abs === file)
                    continue;
                const digest = hashOf(abs);
                if (digest === null) {
                    missing.set(`${file}|${urlPath}`, { file: path.relative(cwd, file), target: urlPath });
                    continue;
                }
                referencesGraded += 1;
                const current = m[3] ? m[3].slice(3) : null;
                if (current === digest)
                    continue;
                const start = m.index + m[1].length;
                next += text.slice(last, start) + `${urlPath}?v=${digest}`;
                last = start + urlPath.length + (m[3]?.length ?? 0);
                const key = `${file}|${urlPath}|${nth}`;
                const first = finalRefs.get(key);
                finalRefs.set(key, {
                    file: path.relative(cwd, file),
                    kind: (first ? first.from : current) === null ? "unversioned" : "reference",
                    target: urlPath,
                    from: first ? first.from : current,
                    to: digest,
                });
            }
            if (last > 0) {
                contents.set(file, next + text.slice(last));
                changed = true;
            }
        }
        if (!changed)
            break;
    }
    changes.push(...finalRefs.values());
    if (passes >= MAX_PASSES) {
        return {
            ...empty("INCONCLUSIVE", `no fixed point after ${MAX_PASSES} passes (reference cycle?)`),
            immutablePrefixes: prefixes,
            filesScanned: textFiles.length,
        };
    }
    if (write) {
        for (const [file, text] of contents) {
            if (original.get(file) !== text)
                fs.writeFileSync(file, text, "utf8");
        }
        // Derived-constant files outside the scanned set are written here.
        for (const c of changes.filter((x) => x.kind === "constant")) {
            const target = path.resolve(cwd, c.file);
            if (!original.has(target)) {
                const text = fs.readFileSync(target, "utf8");
                const assign = new RegExp(`(\\b${escapeRe(c.target)}\\s*=\\s*)(["'])([^"']*)\\2`);
                fs.writeFileSync(target, text.replace(assign, `$1$2${c.to}$2`), "utf8");
            }
        }
    }
    const missingTargets = [...missing.values()];
    if (referencesGraded === 0 && constantsGraded === 0) {
        return {
            ...empty("INCONCLUSIVE", "no immutable asset references found (degenerate sample)"),
            immutablePrefixes: prefixes,
            filesScanned: textFiles.length,
            missingTargets,
        };
    }
    const failed = changes.length > 0 || missingTargets.length > 0;
    const status = write ? (missingTargets.length ? "FAIL" : "STAMPED") : failed ? "FAIL" : "PASS";
    return {
        status,
        exitCode: status === "FAIL" ? 1 : 0,
        immutablePrefixes: prefixes,
        filesScanned: textFiles.length,
        referencesGraded,
        constantsGraded,
        passes: passes + 1,
        changes,
        missingTargets,
    };
}
