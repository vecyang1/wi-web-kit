// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { auditEnums, formatEnumAudit, type EnumAuditConfig } from "../src/enum-audit.js";
import { runEnumAuditCli } from "../src/enum-audit-cli.js";

const tmpDirs: string[] = [];

function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wi-enum-audit-"));
  tmpDirs.push(dir);
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body, "utf8");
  }
  return dir;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const SOURCE = `export const KEYS = Object.freeze(["beauty", "pets", "other"]);\nexport const FEATURED = ["beauty"];\n`;
const options = (vals: string[]) => vals.map((v) => `<option value="${v}">${v}</option>`).join("");
const checks = (vals: string[]) => vals.map((v) => `<label><input type="checkbox" name="categories" value="${v}"></label>`).join("");

function goodFiles(): Record<string, string> {
  return {
    "src/categories.js": SOURCE,
    "public/index.html": `<form id="signup">${checks(["beauty", "pets", "other"])}<select name="category"><option value="">Pick</option>${options(["beauty", "pets", "other"])}</select></form><button data-tab="all"></button><button data-tab="beauty"></button>`,
    "public/app.js": `var VALID = ["all", "beauty", "pets", "other"];\nvar LABELS = {\n  beauty: function () { return t("x", { defaultValue: "Beauty" }); },\n  // comment: not a key\n  pets: function () { return "Pets, cats"; },\n  "other": function () { return "Other"; }\n};\n`,
    "public/locales/en/common.json": JSON.stringify({ categories: { beauty: "Beauty", pets: "Pets", other: "Other" } }),
    "public/locales/zh/common.json": JSON.stringify({ categories: { beauty: "美妆", pets: "宠物", other: "其他" } }),
  };
}

const CONFIG: EnumAuditConfig = {
  enums: [
    {
      name: "categories",
      source: { module: "src/categories.js", export: "KEYS" },
      subsets: { featured: { module: "src/categories.js", export: "FEATURED" } },
      surfaces: [
        { kind: "html-select", files: "public/**/*.html", name: "category" },
        { kind: "html-checkboxes", files: "public/**/*.html", name: "categories" },
        { kind: "html-attr", files: "public/index.html", attr: "data-tab", expect: ["all", "@featured"] },
        { kind: "js-array", file: "public/app.js", variable: "VALID", expect: ["all", "@all"] },
        { kind: "js-object-keys", file: "public/app.js", variable: "LABELS" },
        { kind: "locale-keys", localesDir: "public/locales", namespace: "common", keys: ["categories.{key}"] },
      ],
    },
  ],
  bannedCopy: {
    files: "public/**/*.{html,json,js}",
    rules: [{ id: "coming-soon", regex: "coming soon|即将开放", flags: "i", reason: "derive availability from data" }],
  },
};

describe("wi-web-kit/enum-audit", () => {
  it("passes when every surface matches the source, and reports what it graded", async () => {
    const r = await auditEnums(CONFIG, { cwd: project(goodFiles()) });
    expect(r.status).toBe("PASS");
    expect(r.exitCode).toBe(0);
    // select + checkboxes + attr + array + object + 2 locales
    expect(r.subjectsGraded).toBe(7);
    expect(r.bannedFilesScanned).toBe(4);
  });

  it("ignores nested keys, comments and commas inside strings in a label map", async () => {
    const r = await auditEnums(CONFIG, { cwd: project(goodFiles()) });
    const labels = r.surfaces.find((s) => s.kind === "js-object-keys");
    expect(labels?.actual).toEqual(["beauty", "pets", "other"]);
  });

  it("fails on a missing option, an extra option, a reordered list and a missing locale key", async () => {
    const files = goodFiles();
    files["public/index.html"] = `<form id="signup">${checks(["beauty", "other"])}<select name="category">${options(["pets", "beauty", "other"])}</select></form><button data-tab="all"></button><button data-tab="beauty"></button><button data-tab="cars"></button>`;
    files["public/locales/zh/common.json"] = JSON.stringify({ categories: { beauty: "美妆", other: "其他" } });
    const r = await auditEnums(CONFIG, { cwd: project(files) });
    expect(r.status).toBe("FAIL");
    const byKind = Object.fromEntries(r.surfaces.filter((s) => s.status === "FAIL").map((s) => [s.kind + ":" + s.where, s]));
    expect(byKind["html-checkboxes:public/index.html#form#signup"].missing).toEqual(["pets"]);
    expect(byKind["html-select:public/index.html#select[name=category]"].orderOk).toBe(false);
    expect(byKind["html-attr:public/index.html[data-tab]"].extra).toEqual(["cars"]);
    expect(byKind["locale-keys:public/locales/zh/common.json"].missing).toEqual(["categories.pets"]);
    expect(formatEnumAudit(r)).toContain("missing pets");
  });

  it("fails on banned availability copy and names file and line", async () => {
    const files = goodFiles();
    files["public/locales/zh/home.json"] = JSON.stringify({ live: { label: "即将开放" } }, null, 1);
    const r = await auditEnums(CONFIG, { cwd: project(files) });
    expect(r.status).toBe("FAIL");
    expect(r.bannedHits).toEqual([
      { rule: "coming-soon", file: "public/locales/zh/home.json", line: 3, match: "即将开放", reason: "derive availability from data" },
    ]);
  });

  it("is INCONCLUSIVE, never PASS, when a surface matches nothing or the source is missing", async () => {
    const dir = project(goodFiles());
    const noMatch: EnumAuditConfig = { enums: [{ ...CONFIG.enums![0], surfaces: [{ kind: "js-array", file: "public/app.js", variable: "RENAMED" }] }] };
    expect((await auditEnums(noMatch, { cwd: dir })).status).toBe("INCONCLUSIVE");
    const noSource: EnumAuditConfig = { enums: [{ ...CONFIG.enums![0], source: { module: "src/missing.js", export: "KEYS" } }] };
    const r = await auditEnums(noSource, { cwd: dir });
    expect(r.status).toBe("INCONCLUSIVE");
    expect(r.exitCode).toBe(2);
  });

  it("reads a JSON source by dotted path", async () => {
    const files = goodFiles();
    files["enum.json"] = JSON.stringify({ taxonomy: { keys: ["beauty", "pets", "other"] } });
    const cfg: EnumAuditConfig = { enums: [{ name: "c", source: { json: "enum.json", path: "taxonomy.keys" }, surfaces: [{ kind: "html-select", files: "public/index.html", name: "category" }] }] };
    expect((await auditEnums(cfg, { cwd: project(files) })).status).toBe("PASS");
  });

  it("CLI exits 0/1/2 and reads enum-audit.config.json from --cwd", async () => {
    const dir = project({ ...goodFiles(), "enum-audit.config.json": JSON.stringify(CONFIG) });
    expect(await runEnumAuditCli(["--cwd", dir, "--json"])).toBe(0);
    fs.writeFileSync(path.join(dir, "public/locales/en/home.json"), JSON.stringify({ a: "Coming soon" }));
    expect(await runEnumAuditCli(["--cwd", dir])).toBe(1);
    expect(await runEnumAuditCli(["--cwd", dir, "--config", "nope.json"])).toBe(2);
  });
});
