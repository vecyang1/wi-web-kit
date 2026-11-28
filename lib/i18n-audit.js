import fs from "node:fs";
import path from "node:path";
const DEFAULT_ALLOWED_HTML_TAGS = new Set(["span", "strong", "em", "a", "br", "code"]);
const PLURAL_SUFFIXES = ["_zero", "_one", "_two", "_few", "_many", "_other"];
const PLURAL_RE = /^(.*)_(zero|one|two|few|many|other)$/;
const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
const HTML_TAG_RE = /<\/?([a-zA-Z][a-zA-Z0-9-]*)([^>]*)>/g;
const UNSAFE_HTML_ATTR_RE = /\bon[a-z]+\s*=|javascript:|vbscript:|data:/i;
const DEFAULT_BCP47 = {
    en: "en-US",
    zh: "zh-CN",
    es: "es-ES",
    fr: "fr-FR",
    ja: "ja-JP",
    ko: "ko-KR",
    de: "de-DE",
    pt: "pt-BR",
    it: "it-IT",
};
const DEFAULT_ALLOW_IDENTICAL = [
    "Acme",
    "Acme LLC",
    "TikTok",
    "Instagram",
    "YouTube",
    "Pinterest",
    "SPF / DKIM / DMARC",
    "AcmeShop",
    "USPS",
    "UPS",
    "FedEx",
    "DHL",
    "17TRACK",
    "hello@example.com",
];
function flattenDict(obj, prefix = "") {
    const out = new Map();
    for (const [k, v] of Object.entries(obj)) {
        const next = prefix ? `${prefix}.${k}` : k;
        if (typeof v === "string") {
            out.set(next, v);
        }
        else if (v && typeof v === "object" && !Array.isArray(v)) {
            for (const [ck, cv] of flattenDict(v, next)) {
                out.set(ck, cv);
            }
        }
    }
    return out;
}
function extractPlaceholders(text) {
    const out = new Set();
    let m;
    PLACEHOLDER_RE.lastIndex = 0;
    while ((m = PLACEHOLDER_RE.exec(text)) !== null) {
        out.add(m[1]);
    }
    return [...out].sort();
}
function getPluralCategories(locale) {
    try {
        const bcp = DEFAULT_BCP47[locale] ?? locale;
        return new Set(new Intl.PluralRules(bcp).resolvedOptions().pluralCategories);
    }
    catch {
        return new Set(["one", "other"]);
    }
}
function globToRegex(pattern) {
    const norm = pattern.replace(/\\/g, "/");
    let re = "^";
    for (let i = 0; i < norm.length; i += 1) {
        const ch = norm[i];
        if (ch === "*") {
            if (norm[i + 1] === "*") {
                re += ".*";
                i += 1;
                if (norm[i + 1] === "/")
                    i += 1;
            }
            else {
                re += "[^/]*";
            }
        }
        else if (ch === "?") {
            re += "[^/]";
        }
        else if (".+^$()|[]{}".includes(ch)) {
            re += `\\${ch}`;
        }
        else {
            re += ch;
        }
    }
    re += "$";
    return new RegExp(re);
}
function expandGlobs(cwd, patterns) {
    if (patterns.length === 0)
        return [];
    const regexes = patterns.map(globToRegex);
    const matched = [];
    const walk = (dir, relBase) => {
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const ent of entries) {
            if (ent.name === "node_modules" || ent.name === ".git" || ent.name === "vendor")
                continue;
            const full = path.join(dir, ent.name);
            const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
            if (ent.isDirectory()) {
                walk(full, rel);
            }
            else if (ent.isFile()) {
                if (regexes.some((rx) => rx.test(rel))) {
                    matched.push(full);
                }
            }
        }
    };
    walk(cwd, "");
    return matched.sort();
}
function extractHtmlKeys(content, defaultNs) {
    const out = [];
    const addRaw = (raw) => {
        const trimmed = raw.trim();
        if (!trimmed)
            return;
        const idx = trimmed.indexOf(":");
        if (idx > 0) {
            out.push({ ns: trimmed.slice(0, idx), key: trimmed.slice(idx + 1) });
        }
        else {
            out.push({ ns: defaultNs, key: trimmed });
        }
    };
    const singleAttrRe = /\bdata-i18n(?:-(?:html|title|description))?\s*=\s*"([^"]+)"/g;
    let m;
    while ((m = singleAttrRe.exec(content)) !== null) {
        addRaw(m[1]);
    }
    const multiAttrRe = /\bdata-i18n-attr\s*=\s*"([^"]+)"/g;
    while ((m = multiAttrRe.exec(content)) !== null) {
        for (const pair of m[1].split(";")) {
            const c = pair.indexOf(":");
            if (c > 0)
                addRaw(pair.slice(c + 1));
        }
    }
    return out;
}
function extractJsKeys(content, defaultNs) {
    const out = [];
    // Matches static string literals: t("ns:key"), t("ns:key", ...), tHtml("ns:key")
    // Excludes dynamic concatenations like t("common:errors." + code) via trailing [,)].
    const callRe = /(?:^|[^a-zA-Z0-9_$])(?:t|tHtml)\(\s*["']([a-zA-Z0-9_.-]+:[a-zA-Z0-9_.-]+|[a-zA-Z0-9_-]+\.[a-zA-Z0-9_.-]+)["']\s*[,)]/g;
    let m;
    while ((m = callRe.exec(content)) !== null) {
        const raw = m[1];
        if (raw.endsWith(".") ||
            raw.endsWith(":") ||
            raw.startsWith("http:") ||
            raw.startsWith("https:") ||
            raw.endsWith(".json") ||
            raw.endsWith(".js")) {
            continue;
        }
        const idx = raw.indexOf(":");
        if (idx > 0) {
            out.push({ ns: raw.slice(0, idx), key: raw.slice(idx + 1) });
        }
        else {
            out.push({ ns: defaultNs, key: raw });
        }
    }
    return out;
}
function baseHasKeyOrPlural(baseMap, key) {
    if (baseMap.has(key))
        return true;
    for (const suffix of PLURAL_SUFFIXES) {
        if (baseMap.has(`${key}${suffix}`))
            return true;
    }
    return false;
}
export function auditI18n(options) {
    const cwd = options.cwd ?? process.cwd();
    const localesDir = path.resolve(cwd, options.localesDir);
    const baseLocale = options.baseLocale ?? "en";
    const allowedTags = new Set((options.allowedHtmlTags ?? [...DEFAULT_ALLOWED_HTML_TAGS]).map((t) => t.toLowerCase()));
    const allowIdentical = new Set([...DEFAULT_ALLOW_IDENTICAL, ...(options.allowIdentical ?? [])]);
    if (!fs.existsSync(localesDir) || !fs.statSync(localesDir).isDirectory()) {
        return {
            status: "INCONCLUSIVE",
            exitCode: 2,
            baseLocale,
            locales: [],
            namespaces: [],
            findings: [
                {
                    severity: "error",
                    rule: "missing_locales_dir",
                    locale: baseLocale,
                    message: `Locales directory not found: ${localesDir}`,
                },
            ],
            errorCount: 1,
            warningCount: 0,
            manifest: null,
        };
    }
    const discoveredLocales = fs
        .readdirSync(localesDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith("."))
        .map((d) => d.name)
        .sort();
    const locales = options.locales && options.locales.length > 0 ? [...options.locales] : discoveredLocales;
    const baseDir = path.join(localesDir, baseLocale);
    if (!fs.existsSync(baseDir) || !fs.statSync(baseDir).isDirectory()) {
        return {
            status: "INCONCLUSIVE",
            exitCode: 2,
            baseLocale,
            locales,
            namespaces: [],
            findings: [
                {
                    severity: "error",
                    rule: "missing_base_locale",
                    locale: baseLocale,
                    message: `Base locale directory not found: ${baseDir}`,
                },
            ],
            errorCount: 1,
            warningCount: 0,
            manifest: null,
        };
    }
    const discoveredNs = fs
        .readdirSync(baseDir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => f.slice(0, -5))
        .sort();
    const namespaces = options.namespaces && options.namespaces.length > 0 ? [...options.namespaces] : discoveredNs;
    if (namespaces.length === 0) {
        return {
            status: "INCONCLUSIVE",
            exitCode: 2,
            baseLocale,
            locales,
            namespaces: [],
            findings: [
                {
                    severity: "error",
                    rule: "no_namespaces",
                    locale: baseLocale,
                    message: `No namespace JSON files found in ${baseDir}`,
                },
            ],
            errorCount: 1,
            warningCount: 0,
            manifest: null,
        };
    }
    const findings = [];
    const loaded = new Map();
    const baseKeyCounts = {};
    for (const loc of locales) {
        const locMap = new Map();
        for (const ns of namespaces) {
            const filePath = path.join(localesDir, loc, `${ns}.json`);
            if (!fs.existsSync(filePath)) {
                findings.push({
                    severity: "error",
                    rule: "missing_file",
                    locale: loc,
                    namespace: ns,
                    file: filePath,
                    message: `Missing locale file ${loc}/${ns}.json`,
                });
                continue;
            }
            try {
                const raw = fs.readFileSync(filePath, "utf8");
                const parsed = JSON.parse(raw);
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                    findings.push({
                        severity: "error",
                        rule: "invalid_json",
                        locale: loc,
                        namespace: ns,
                        file: filePath,
                        message: `${loc}/${ns}.json must contain a JSON object`,
                    });
                    continue;
                }
                locMap.set(ns, flattenDict(parsed));
            }
            catch (err) {
                findings.push({
                    severity: "error",
                    rule: "invalid_json",
                    locale: loc,
                    namespace: ns,
                    file: filePath,
                    message: `Malformed JSON in ${loc}/${ns}.json: ${err.message}`,
                });
            }
        }
        loaded.set(loc, locMap);
    }
    const baseNsMaps = loaded.get(baseLocale) ?? new Map();
    let totalBaseKeys = 0;
    for (const ns of namespaces) {
        const count = baseNsMaps.get(ns)?.size ?? 0;
        baseKeyCounts[ns] = count;
        totalBaseKeys += count;
    }
    const localeReports = {};
    for (const loc of locales) {
        const locNsMaps = loaded.get(loc) ?? new Map();
        const pluralCats = getPluralCategories(loc);
        let totalKeys = 0;
        let missingCount = 0;
        let extraCount = 0;
        let placeholderErrors = 0;
        let htmlErrors = 0;
        let emptyValues = 0;
        let untranslatedSuspects = 0;
        for (const ns of namespaces) {
            const baseMap = baseNsMaps.get(ns) ?? new Map();
            const targetMap = locNsMaps.get(ns) ?? new Map();
            totalKeys += targetMap.size;
            // Group base plural stems
            const basePluralStems = new Set();
            for (const bk of baseMap.keys()) {
                const pm = PLURAL_RE.exec(bk);
                if (pm)
                    basePluralStems.add(pm[1]);
            }
            // 1. Check missing keys & per-key parity
            const checkedPluralStems = new Set();
            for (const [bk, baseVal] of baseMap.entries()) {
                const pm = PLURAL_RE.exec(bk);
                if (pm) {
                    const stem = pm[1];
                    const suffix = pm[2];
                    if (loc !== baseLocale) {
                        // For single-category locales (zh, ja, ko -> only "other"), allow stem_other OR bare stem
                        if (!pluralCats.has(suffix)) {
                            if (!checkedPluralStems.has(stem)) {
                                checkedPluralStems.add(stem);
                                if (!targetMap.has(`${stem}_other`) && !targetMap.has(stem)) {
                                    missingCount += 1;
                                    findings.push({
                                        severity: "error",
                                        rule: "missing_key",
                                        locale: loc,
                                        namespace: ns,
                                        key: `${stem}_other`,
                                        message: `Missing plural key "${stem}_other" (or "${stem}") in ${loc}/${ns}.json`,
                                    });
                                }
                            }
                            continue;
                        }
                    }
                }
                const targetVal = targetMap.get(bk) ?? (pm && !pluralCats.has("one") ? targetMap.get(pm[1]) : undefined);
                if (targetVal === undefined) {
                    missingCount += 1;
                    findings.push({
                        severity: "error",
                        rule: "missing_key",
                        locale: loc,
                        namespace: ns,
                        key: bk,
                        message: `Missing key "${bk}" in ${loc}/${ns}.json`,
                    });
                    continue;
                }
                // Empty value check
                if (targetVal.trim().length === 0) {
                    emptyValues += 1;
                    findings.push({
                        severity: "error",
                        rule: "empty_value",
                        locale: loc,
                        namespace: ns,
                        key: bk,
                        message: `Empty translation value for "${bk}" in ${loc}/${ns}.json`,
                    });
                    continue;
                }
                // Placeholder parity
                const baseVars = extractPlaceholders(baseVal);
                const targetVars = extractPlaceholders(targetVal);
                if (baseVars.join(",") !== targetVars.join(",")) {
                    placeholderErrors += 1;
                    findings.push({
                        severity: "error",
                        rule: "placeholder_mismatch",
                        locale: loc,
                        namespace: ns,
                        key: bk,
                        message: `Placeholder mismatch for "${bk}" in ${loc}/${ns}.json: expected [${baseVars.join(", ")}], got [${targetVars.join(", ")}]`,
                    });
                }
                // HTML tag allowlist & safety check
                let tagMatch;
                HTML_TAG_RE.lastIndex = 0;
                while ((tagMatch = HTML_TAG_RE.exec(targetVal)) !== null) {
                    const tag = tagMatch[1].toLowerCase();
                    const attrs = tagMatch[2] ?? "";
                    if (!allowedTags.has(tag) || UNSAFE_HTML_ATTR_RE.test(attrs)) {
                        htmlErrors += 1;
                        findings.push({
                            severity: "error",
                            rule: "unsafe_html",
                            locale: loc,
                            namespace: ns,
                            key: bk,
                            message: `Disallowed HTML tag or attribute in "${bk}" (${loc}/${ns}.json): <${tag}>`,
                        });
                    }
                }
                // Untranslated suspect detection (non-base, > 24 chars, byte-identical to base, not allowlisted)
                if (loc !== baseLocale &&
                    baseVal.length > 24 &&
                    targetVal === baseVal &&
                    !allowIdentical.has(baseVal) &&
                    !/^https?:\/\/\S+$/.test(baseVal) &&
                    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(baseVal)) {
                    untranslatedSuspects += 1;
                    findings.push({
                        severity: options.strict ? "error" : "warning",
                        rule: "untranslated_suspect",
                        locale: loc,
                        namespace: ns,
                        key: bk,
                        message: `Suspicious untranslated string (>24 chars identical to ${baseLocale}) for "${bk}" in ${loc}/${ns}.json`,
                    });
                }
            }
            // 2. Extra / orphan key check
            for (const tk of targetMap.keys()) {
                if (baseMap.has(tk))
                    continue;
                // Allow locale-valid plural variants of a known base plural stem (e.g. es/fr _many or zh bare stem)
                if (basePluralStems.has(tk))
                    continue;
                const tpm = PLURAL_RE.exec(tk);
                if (tpm && basePluralStems.has(tpm[1]) && pluralCats.has(tpm[2]))
                    continue;
                extraCount += 1;
                findings.push({
                    severity: "error",
                    rule: "extra_key",
                    locale: loc,
                    namespace: ns,
                    key: tk,
                    message: `Orphan extra key "${tk}" in ${loc}/${ns}.json not present in ${baseLocale}/${ns}.json`,
                });
            }
        }
        const covered = Math.max(0, totalBaseKeys - missingCount);
        const coveragePct = totalBaseKeys > 0 ? Math.round((covered / totalBaseKeys) * 1000) / 10 : 100;
        localeReports[loc] = {
            bcp47: DEFAULT_BCP47[loc] ?? loc,
            total_keys: totalKeys,
            missing: missingCount,
            extra: extraCount,
            placeholder_errors: placeholderErrors,
            html_errors: htmlErrors,
            empty_values: emptyValues,
            untranslated_suspects: untranslatedSuspects,
            coverage_pct: coveragePct,
        };
    }
    // 3. Code reference scan (HTML + JS -> assert referenced keys exist in base locale)
    const htmlFiles = expandGlobs(cwd, options.scanHtml ?? []);
    for (const f of htmlFiles) {
        const content = fs.readFileSync(f, "utf8");
        const refs = extractHtmlKeys(content, namespaces[0]);
        for (const ref of refs) {
            const nsMap = baseNsMaps.get(ref.ns);
            if (!nsMap || !baseHasKeyOrPlural(nsMap, ref.key)) {
                findings.push({
                    severity: "error",
                    rule: "missing_referenced_key",
                    locale: baseLocale,
                    namespace: ref.ns,
                    key: ref.key,
                    file: path.relative(cwd, f),
                    message: `HTML references missing key "${ref.ns}:${ref.key}" in ${path.relative(cwd, f)}`,
                });
            }
        }
    }
    const jsFiles = expandGlobs(cwd, options.scanJs ?? []);
    for (const f of jsFiles) {
        const content = fs.readFileSync(f, "utf8");
        const refs = extractJsKeys(content, namespaces[0]);
        for (const ref of refs) {
            const nsMap = baseNsMaps.get(ref.ns);
            if (!nsMap || !baseHasKeyOrPlural(nsMap, ref.key)) {
                findings.push({
                    severity: "error",
                    rule: "missing_referenced_key",
                    locale: baseLocale,
                    namespace: ref.ns,
                    key: ref.key,
                    file: path.relative(cwd, f),
                    message: `JS references missing key "${ref.ns}:${ref.key}" in ${path.relative(cwd, f)}`,
                });
            }
        }
    }
    const manifest = {
        schema_version: 1,
        generated_at: new Date().toISOString(),
        base_locale: baseLocale,
        namespaces,
        base_key_counts: baseKeyCounts,
        locales: localeReports,
    };
    if (options.writeManifest) {
        const outPath = path.resolve(cwd, options.writeManifest);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    }
    const errorCount = findings.filter((f) => f.severity === "error").length;
    const warningCount = findings.filter((f) => f.severity === "warning").length;
    const failed = errorCount > 0 || (Boolean(options.strict) && warningCount > 0);
    return {
        status: failed ? "FAIL" : "PASS",
        exitCode: failed ? 1 : 0,
        baseLocale,
        locales,
        namespaces,
        findings,
        errorCount,
        warningCount,
        manifest,
    };
}
