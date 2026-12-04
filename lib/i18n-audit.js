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
    "zh-TW": "zh-Hant-TW",
    "zh-HK": "zh-Hant-HK",
    es: "es-ES",
    fr: "fr-FR",
    ja: "ja-JP",
    ko: "ko-KR",
    de: "de-DE",
    pt: "pt-BR",
    it: "it-IT",
    vi: "vi-VN",
    th: "th-TH",
    id: "id-ID",
    ar: "ar-SA",
    ru: "ru-RU",
    tr: "tr-TR",
    nl: "nl-NL",
    pl: "pl-PL",
};
const SKIP_WALK_DIRS = new Set([
    "node_modules",
    ".git",
    "vendor",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".ruff_cache",
    ".scratch",
    "dist",
]);
const CJK_RE = /[\u4e00-\u9fff]/;
const DEFAULT_CJK_SCAN_EXTS = new Set([".html", ".js", ".mjs", ".ts", ".tsx", ".py"]);
const MAX_CJK_FINDINGS_PER_FILE = 25;
/**
 * Generic proper nouns that stay identical across locales. Product and company names
 * belong to the consuming project: pass them with --allow-identical (or allowIdentical).
 */
const DEFAULT_ALLOW_IDENTICAL = [
    "TikTok",
    "Instagram",
    "YouTube",
    "Pinterest",
    "SPF / DKIM / DMARC",
    "USPS",
    "UPS",
    "FedEx",
    "DHL",
    "17TRACK",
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
function expandGlobs(cwd, patterns, defaultDirGlobs) {
    if (patterns.length === 0)
        return [];
    const normalizedPatterns = [];
    for (const rawPattern of patterns) {
        const clean = rawPattern.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
        if (!clean)
            continue;
        const hasGlob = /[*?]/.test(clean);
        if (!hasGlob && defaultDirGlobs && defaultDirGlobs.length > 0) {
            const candidate = path.resolve(cwd, clean);
            try {
                if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
                    const prefix = clean === "." ? "" : `${clean}/`;
                    for (const dg of defaultDirGlobs) {
                        normalizedPatterns.push(`${prefix}${dg}`);
                    }
                    continue;
                }
            }
            catch {
                // Fall through to exact pattern matching
            }
        }
        normalizedPatterns.push(clean);
    }
    if (normalizedPatterns.length === 0)
        return [];
    const regexes = normalizedPatterns.map(globToRegex);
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
            if (SKIP_WALK_DIRS.has(ent.name))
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
    return [...new Set(matched)].sort();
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
function stripPythonComments(content) {
    return content
        .split(/\r?\n/)
        .map((line) => (line.trimStart().startsWith("#") ? "" : line))
        .join("\n");
}
function extractPyKeys(content, defaultNs) {
    const out = [];
    const cleaned = stripPythonComments(content);
    const callRe = /(?:^|[^a-zA-Z0-9_])(?:t|localize|translate|localized_error|localized_error_payload)\(\s*(?:key\s*=\s*)?["']([a-zA-Z0-9_.-]+:[a-zA-Z0-9_.-]+|[a-zA-Z0-9_-]+\.[a-zA-Z0-9_.-]+)["']\s*[,)]/g;
    let m;
    while ((m = callRe.exec(cleaned)) !== null) {
        const raw = m[1];
        if (raw.endsWith(".") ||
            raw.endsWith(":") ||
            raw.startsWith("http:") ||
            raw.startsWith("https:") ||
            raw.endsWith(".json") ||
            raw.endsWith(".py") ||
            raw.endsWith(".js") ||
            raw.endsWith(".html")) {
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
function extractPyDefaults(content, defaultNs) {
    const out = [];
    const cleaned = stripPythonComments(content);
    const callRe = /(?:^|[^a-zA-Z0-9_])(t|localize|translate)\(\s*(?:key\s*=\s*)?(["'])([a-zA-Z0-9_.-]+:[a-zA-Z0-9_.-]+)\2([^)\n]*)\)/g;
    const defaultRe = /\bdefault(?:_value)?\s*=\s*("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')/;
    let m;
    while ((m = callRe.exec(cleaned)) !== null) {
        const dm = defaultRe.exec(m[4]);
        if (!dm)
            continue;
        const value = unquoteJsLiteral(dm[1]);
        if (value === null)
            continue;
        const { ns, key } = splitNsKey(m[3], defaultNs);
        out.push({ ns, key, value, where: `${m[1]}("${m[3]}") default` });
    }
    return out;
}
function scanHardcodedCjkLines(filePath, content) {
    const ext = path.extname(filePath).toLowerCase();
    const hits = [];
    let sanitized = content;
    // Replace comments/docstrings/style blocks with newline-preserving spaces so line numbers remain exact.
    const preserveNewlines = (match) => match.replace(/[^\n]/g, " ");
    if (ext === ".html") {
        sanitized = sanitized
            .replace(/<!--[\s\S]*?-->/g, preserveNewlines)
            .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, preserveNewlines);
    }
    else if (ext === ".py") {
        sanitized = sanitized
            .replace(/"""[\s\S]*?"""/g, preserveNewlines)
            .replace(/'''[\s\S]*?'''/g, preserveNewlines);
    }
    else {
        sanitized = sanitized.replace(/\/\*[\s\S]*?\*\//g, preserveNewlines);
    }
    const lines = sanitized.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed)
            continue;
        if (ext === ".py" && trimmed.startsWith("#"))
            continue;
        if (ext !== ".py" && ext !== ".html" && (trimmed.startsWith("//") || trimmed.startsWith("*"))) {
            continue;
        }
        // Strip trailing single-line comments before testing
        let codePart = raw;
        if (ext === ".py") {
            codePart = raw.replace(/(^|\s)#.*$/, "");
        }
        else if (ext !== ".html") {
            codePart = raw.replace(/(^|\s)\/\/.*$/, "");
        }
        // Allow explicit locale metadata labels (switcher native names)
        if (/\bdata-lang-option\s*=/.test(codePart) ||
            /\b(?:nativeLabel|shortLabel|native_name|chinese_name)\s*[:=]/.test(codePart)) {
            continue;
        }
        if (CJK_RE.test(codePart)) {
            hits.push({ line: i + 1, text: trimmed.slice(0, 80) });
        }
    }
    return hits;
}
/*
 * Default-copy drift.
 *
 * On the base locale the runtime may never fetch a catalog: it shows the text
 * already in the HTML and the `defaultValue` passed to t()/tHtml(). Those inline
 * copies are therefore what base-locale visitors read, and they silently drift
 * from the catalog when only the JSON is edited. These extractors return every
 * literal default so the audit can compare it with the base catalog value.
 */
const HTML_ENTITIES = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    middot: "·",
    mdash: "—",
    ndash: "–",
    hellip: "…",
    rarr: "→",
    larr: "←",
    copy: "©",
};
function decodeHtmlEntities(text) {
    return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, body) => {
        if (body[0] === "#") {
            const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
            return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
        }
        return HTML_ENTITIES[body] ?? whole;
    });
}
function normalizeCopy(text) {
    return decodeHtmlEntities(text).replace(/\s+/g, " ").trim();
}
function unquoteJsLiteral(literal) {
    const quote = literal[0];
    const body = literal.slice(1, -1);
    try {
        if (quote === '"')
            return JSON.parse(literal);
        return JSON.parse(`"${body.replace(/\\'/g, "'").replace(/"/g, '\\"')}"`);
    }
    catch {
        return null;
    }
}
function splitNsKey(raw, defaultNs) {
    const idx = raw.indexOf(":");
    return idx > 0 ? { ns: raw.slice(0, idx), key: raw.slice(idx + 1) } : { ns: defaultNs, key: raw };
}
function extractJsDefaults(content, defaultNs) {
    const out = [];
    // Options object body: string literals (which may contain "{{param}}" braces) or any non-brace character.
    const callRe = /(?:^|[^a-zA-Z0-9_$])(t|tHtml)\(\s*(["'])([a-zA-Z0-9_.-]+:[a-zA-Z0-9_.-]+)\2\s*,\s*\{((?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|[^{}"'])*)\}\s*\)/g;
    const defaultRe = /\bdefaultValue\s*:\s*("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')\s*(?:,|$)/;
    let m;
    while ((m = callRe.exec(content)) !== null) {
        const dm = defaultRe.exec(m[4]);
        if (!dm)
            continue;
        const value = unquoteJsLiteral(dm[1]);
        if (value === null)
            continue;
        const { ns, key } = splitNsKey(m[3], defaultNs);
        out.push({ ns, key, value, where: `${m[1]}("${m[3]}") defaultValue` });
    }
    return out;
}
function extractHtmlDefaults(content, defaultNs) {
    const out = [];
    const textRe = /<([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*)>([^<]*)<\/\1>/g;
    const htmlRe = /<([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*\bdata-i18n-html="[^"]+"[^>]*)>([\s\S]*?)<\/\1>/g;
    const tagRe = /<[a-zA-Z][a-zA-Z0-9-]*\b([^>]*\bdata-i18n-attr="[^"]+"[^>]*)>/g;
    let m;
    while ((m = textRe.exec(content)) !== null) {
        const attrs = m[2];
        const km = /\bdata-i18n="([^"]+)"/.exec(attrs);
        if (!km || /\bdata-i18n-params=/.test(attrs) || !m[3].trim())
            continue;
        const { ns, key } = splitNsKey(km[1], defaultNs);
        out.push({ ns, key, value: m[3], where: `data-i18n="${km[1]}" text` });
    }
    while ((m = htmlRe.exec(content)) !== null) {
        const attrs = m[2];
        const km = /\bdata-i18n-html="([^"]+)"/.exec(attrs);
        if (!km || /\bdata-i18n-params=/.test(attrs) || !m[3].trim())
            continue;
        // A nested element with the same tag name makes the lazy match end early; skip rather than misreport.
        if (new RegExp(`<${m[1]}\\b`, "i").test(m[3]))
            continue;
        const { ns, key } = splitNsKey(km[1], defaultNs);
        out.push({ ns, key, value: m[3], where: `data-i18n-html="${km[1]}" markup` });
    }
    while ((m = tagRe.exec(content)) !== null) {
        const attrs = m[1];
        const spec = /\bdata-i18n-attr="([^"]+)"/.exec(attrs);
        if (!spec || /\bdata-i18n-params=/.test(attrs))
            continue;
        for (const pair of spec[1].split(";")) {
            const c = pair.indexOf(":");
            if (c <= 0)
                continue;
            const attrName = pair.slice(0, c).trim();
            const raw = pair.slice(c + 1).trim();
            const am = new RegExp(`\\s${attrName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}="([^"]*)"`).exec(attrs);
            if (!am || !am[1].trim())
                continue;
            const { ns, key } = splitNsKey(raw, defaultNs);
            out.push({ ns, key, value: am[1], where: `${attrName} attribute (${raw})` });
        }
    }
    return out;
}
/** Base value for a key, or every plural variant when the key is a plural stem. */
function baseCandidates(baseMap, key) {
    if (baseMap.has(key))
        return [baseMap.get(key)];
    const out = [];
    for (const suffix of PLURAL_SUFFIXES) {
        const v = baseMap.get(`${key}${suffix}`);
        if (v !== undefined)
            out.push(v);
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
            defaultsGraded: 0,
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
            defaultsGraded: 0,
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
            defaultsGraded: 0,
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
    // 3. Code reference scan (HTML + JS + Python -> assert referenced keys exist in base locale)
    const htmlFiles = expandGlobs(cwd, options.scanHtml ?? [], ["**/*.html"]);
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
    const jsFiles = expandGlobs(cwd, options.scanJs ?? [], ["**/*.js", "**/*.mjs", "**/*.ts", "**/*.tsx"]);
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
    const pyFiles = expandGlobs(cwd, options.scanPy ?? [], ["**/*.py"]);
    for (const f of pyFiles) {
        const content = fs.readFileSync(f, "utf8");
        const refs = extractPyKeys(content, namespaces[0]);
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
                    message: `Python references missing key "${ref.ns}:${ref.key}" in ${path.relative(cwd, f)}`,
                });
            }
        }
    }
    // 4. Default-copy drift (inline base-locale copy in HTML/JS/Python must equal the base catalog)
    const checkDefaults = options.checkDefaults !== false;
    let defaultsGraded = 0;
    if (checkDefaults) {
        const sources = [];
        for (const f of htmlFiles) {
            sources.push({ file: f, defaults: extractHtmlDefaults(fs.readFileSync(f, "utf8"), namespaces[0]), rule: "html_default_drift" });
        }
        for (const f of jsFiles) {
            sources.push({ file: f, defaults: extractJsDefaults(fs.readFileSync(f, "utf8"), namespaces[0]), rule: "default_value_drift" });
        }
        for (const f of pyFiles) {
            sources.push({ file: f, defaults: extractPyDefaults(fs.readFileSync(f, "utf8"), namespaces[0]), rule: "default_value_drift" });
        }
        for (const src of sources) {
            for (const d of src.defaults) {
                const nsMap = baseNsMaps.get(d.ns);
                if (!nsMap)
                    continue;
                const candidates = baseCandidates(nsMap, d.key);
                if (candidates.length === 0)
                    continue; // reported by missing_referenced_key
                // HTML shows the rendered text, so a templated catalog value cannot be compared with it.
                // JS/Python defaultValue literals are templates themselves and are compared as-is.
                if (src.rule === "html_default_drift" && candidates.some((c) => c.includes("{{")))
                    continue;
                defaultsGraded += 1;
                const inline = normalizeCopy(d.value);
                if (candidates.some((c) => normalizeCopy(c) === inline))
                    continue;
                findings.push({
                    severity: "error",
                    rule: src.rule,
                    locale: baseLocale,
                    namespace: d.ns,
                    key: d.key,
                    file: path.relative(cwd, src.file),
                    message: `Inline ${d.where} in ${path.relative(cwd, src.file)} differs from ${baseLocale}/${d.ns}.json "${d.key}": inline "${inline.slice(0, 90)}" vs catalog "${normalizeCopy(candidates[0]).slice(0, 90)}"`,
                });
            }
        }
    }
    // 5. Optional strict gate: ban hardcoded CJK strings in migrated code surfaces
    const cjkTargets = expandGlobs(cwd, options.banHardcodedCjk ?? [], ["**/*.html", "**/*.js", "**/*.mjs", "**/*.ts", "**/*.tsx", "**/*.py"]);
    if (cjkTargets.length > 0) {
        const allowCjkRegexes = (options.allowCjkPaths ?? []).map(globToRegex);
        const resolvedLocalesPrefix = `${localesDir}${path.sep}`;
        for (const f of cjkTargets) {
            if (f === localesDir || f.startsWith(resolvedLocalesPrefix))
                continue;
            if (!DEFAULT_CJK_SCAN_EXTS.has(path.extname(f).toLowerCase()))
                continue;
            const relPosix = path.relative(cwd, f).replace(/\\/g, "/");
            if (allowCjkRegexes.some((rx) => rx.test(relPosix)))
                continue;
            const hits = scanHardcodedCjkLines(f, fs.readFileSync(f, "utf8"));
            for (const hit of hits.slice(0, MAX_CJK_FINDINGS_PER_FILE)) {
                findings.push({
                    severity: "error",
                    rule: "hardcoded_cjk",
                    locale: baseLocale,
                    file: `${relPosix}:${hit.line}`,
                    message: `Hardcoded CJK string in ${relPosix}:${hit.line}: "${hit.text}"`,
                });
            }
            if (hits.length > MAX_CJK_FINDINGS_PER_FILE) {
                findings.push({
                    severity: "error",
                    rule: "hardcoded_cjk",
                    locale: baseLocale,
                    file: relPosix,
                    message: `${hits.length - MAX_CJK_FINDINGS_PER_FILE} additional hardcoded CJK line(s) omitted in ${relPosix}`,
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
        defaultsGraded,
        manifest,
    };
}
