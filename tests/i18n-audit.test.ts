import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { auditI18n } from "../src/i18n-audit.js";
import { runI18nAuditCli } from "../src/i18n-audit-cli.js";

const tmpDirs: string[] = [];

function makeFixture(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wi-i18n-audit-"));
  tmpDirs.push(dir);
  const localesDir = path.join(dir, "public", "locales");
  const files: Record<string, Record<string, unknown>> = {
    "en/common.json": {
      nav: { home: "Home", brand: "Acme" },
      greeting: "Welcome {{name}}",
      slots_one: "{{count}} slot left",
      slots_other: "{{count}} slots left",
      cta_html: 'Email <a href="mailto:hello@example.com">support</a>',
    },
    "zh/common.json": {
      nav: { home: "首页", brand: "Acme" },
      greeting: "欢迎 {{name}}",
      slots_other: "剩余 {{count}} 个名额",
      cta_html: '联系 <a href="mailto:hello@example.com">支持团队</a>',
    },
    "es/common.json": {
      nav: { home: "Inicio", brand: "Acme" },
      greeting: "Bienvenido {{name}}",
      slots_one: "Queda {{count}} plaza",
      slots_other: "Quedan {{count}} plazas",
      cta_html: 'Escribir a <a href="mailto:hello@example.com">soporte</a>',
    },
    "fr/common.json": {
      nav: { home: "Accueil", brand: "Acme" },
      greeting: "Bienvenue {{name}}",
      slots_one: "{{count}} place restante",
      slots_other: "{{count}} places restantes",
      cta_html: 'Contacter le <a href="mailto:hello@example.com">support</a>',
    },
    "ja/common.json": {
      nav: { home: "ホーム", brand: "Acme" },
      greeting: "ようこそ {{name}}",
      slots_other: "残り{{count}}枠",
      cta_html: '<a href="mailto:hello@example.com">サポート</a>に連絡',
    },
    "ko/common.json": {
      nav: { home: "홈", brand: "Acme" },
      greeting: "{{name}}님 환영합니다",
      slots_other: "남은 자리 {{count}}개",
      cta_html: '<a href="mailto:hello@example.com">지원팀</a> 문의',
    },
  };

  for (const [rel, obj] of Object.entries(files)) {
    const full = path.join(localesDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, JSON.stringify(obj, null, 2), "utf8");
  }

  fs.mkdirSync(path.join(dir, "public", "assets"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "public", "index.html"),
    `<html data-i18n-title="common:nav.home"><a data-i18n="common:nav.home">Home</a><p data-i18n-html="common:cta_html"></p></html>`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(dir, "public", "assets", "app.js"),
    `const msg = i18n.t("common:greeting", { name: "Ada" }); const s = i18n.t("common:slots", { count: 2 }); const dyn = i18n.t("common:nav." + k);`,
    "utf8",
  );

  return dir;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("wi-web-kit/i18n-audit", () => {
  it("passes (exit 0) across all 6 locales with plural awareness and writes valid manifest", () => {
    const root = makeFixture();
    const manifestPath = path.join(root, "public", "locales", "manifest.json");
    const res = auditI18n({
      cwd: root,
      localesDir: "public/locales",
      baseLocale: "en",
      locales: ["en", "zh", "es", "fr", "ja", "ko"],
      namespaces: ["common"],
      scanHtml: ["public/**/*.html"],
      scanJs: ["public/assets/*.js"],
      writeManifest: "public/locales/manifest.json",
      strict: true,
    });

    expect(res.status).toBe("PASS");
    expect(res.exitCode).toBe(0);
    expect(res.findings).toEqual([]);
    expect(fs.existsSync(manifestPath)).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    expect(manifest.schema_version).toBe(1);
    expect(manifest.base_locale).toBe("en");
    expect(manifest.locales.zh.coverage_pct).toBe(100);
    expect(manifest.locales.es.coverage_pct).toBe(100);
    expect(manifest.locales.ja.missing).toBe(0);
  });

  it("fails (exit 1) on missing keys, extra keys, placeholder mismatch, unsafe HTML, empty values, untranslated suspects, and missing code refs", () => {
    const root = makeFixture();
    // Inject defects into zh & en + HTML
    const enPath = path.join(root, "public", "locales", "en", "common.json");
    const enObj = JSON.parse(fs.readFileSync(enPath, "utf8"));
    enObj.long_sentence = "This is a long English sentence that must be translated.";
    fs.writeFileSync(enPath, JSON.stringify(enObj, null, 2), "utf8");

    const zhPath = path.join(root, "public", "locales", "zh", "common.json");
    const zhObj = JSON.parse(fs.readFileSync(zhPath, "utf8"));
    zhObj.greeting = "欢迎 {{wrong_var}}";
    zhObj.cta_html = '<script>alert(1)</script>';
    zhObj.nav.home = "";
    zhObj.orphan_extra = "unused";
    zhObj.long_sentence = enObj.long_sentence;
    fs.writeFileSync(zhPath, JSON.stringify(zhObj, null, 2), "utf8");

    fs.writeFileSync(
      path.join(root, "public", "index.html"),
      `<span data-i18n="common:nonexistent.key">Bad</span>`,
      "utf8",
    );

    const res = auditI18n({
      cwd: root,
      localesDir: "public/locales",
      baseLocale: "en",
      locales: ["en", "zh"],
      namespaces: ["common"],
      scanHtml: ["public/**/*.html"],
      strict: true,
    });

    expect(res.status).toBe("FAIL");
    expect(res.exitCode).toBe(1);
    const rules = new Set(res.findings.map((f) => f.rule));
    expect(rules.has("placeholder_mismatch")).toBe(true);
    expect(rules.has("unsafe_html")).toBe(true);
    expect(rules.has("empty_value")).toBe(true);
    expect(rules.has("extra_key")).toBe(true);
    expect(rules.has("untranslated_suspect")).toBe(true);
    expect(rules.has("missing_referenced_key")).toBe(true);
  });

  it("returns INCONCLUSIVE (exit 2) when locales dir is missing or CLI args invalid", () => {
    const res = auditI18n({ localesDir: "/nonexistent/wi-i18n-locales-dir" });
    expect(res.status).toBe("INCONCLUSIVE");
    expect(res.exitCode).toBe(2);

    expect(runI18nAuditCli([])).toBe(2);
    expect(runI18nAuditCli(["--unknown-flag"])).toBe(2);
    expect(runI18nAuditCli(["--help"])).toBe(0);
  });
});
