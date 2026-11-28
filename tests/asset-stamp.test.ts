import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readImmutablePrefixes, stampAssets } from "../src/asset-stamp.js";
import { runAssetStampCli } from "../src/asset-stamp-cli.js";

const tmpDirs: string[] = [];
const h = (s: string | Buffer) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 10);

function site(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wi-asset-stamp-"));
  tmpDirs.push(dir);
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body, "utf8");
  }
  return dir;
}

const HEADERS = "/*\n  X-Frame-Options: DENY\n\n/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n\n/locales/*\n  Cache-Control: public, max-age=3600\n";

afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("wi-web-kit/asset-stamp", () => {
  it("reads immutable prefixes from _headers", () => {
    const dir = site({ "public/_headers": HEADERS });
    expect(readImmutablePrefixes(path.join(dir, "public"))).toEqual(["/assets/"]);
  });

  it("stamps references, follows module imports and derived constants to a fixed point, then checks clean", () => {
    const dir = site({
      "public/_headers": HEADERS,
      "public/index.html":
        '<link href="/assets/site.css?v=1.0.0"><script type="module" src="/assets/boot.js?v=1"></script><img src="/assets/img/a.webp">',
      "public/assets/site.css": "body{background:url(/assets/img/a.webp)}",
      "public/assets/boot.js": 'import { x } from "/assets/vendor/lib.mjs?v=0.1.0";\nexport const LOCALE_VERSION = "1.0.0";',
      "public/assets/vendor/lib.mjs": "export const x = 1;",
      "public/assets/img/a.webp": "IMG",
      "public/locales/en/common.json": '{"a":"b"}',
    });
    const consts = [{ name: "LOCALE_VERSION", glob: "public/locales/**/*.json", file: "public/assets/boot.js" }];

    const before = stampAssets({ cwd: dir, root: "public", derivedConstants: consts });
    expect(before.status).toBe("FAIL");
    expect(before.exitCode).toBe(1);
    const kinds = before.changes.map((c) => `${c.kind}:${c.target}`);
    expect(kinds).toContain("constant:LOCALE_VERSION");
    expect(kinds).toContain("unversioned:/assets/img/a.webp");
    expect(kinds).toContain("reference:/assets/boot.js");

    const stamped = stampAssets({ cwd: dir, root: "public", derivedConstants: consts, write: true });
    expect(stamped.status).toBe("STAMPED");

    const lib = fs.readFileSync(path.join(dir, "public/assets/vendor/lib.mjs"));
    const boot = fs.readFileSync(path.join(dir, "public/assets/boot.js"), "utf8");
    expect(boot).toContain(`/assets/vendor/lib.mjs?v=${h(lib)}`);
    const html = fs.readFileSync(path.join(dir, "public/index.html"), "utf8");
    expect(html).toContain(`/assets/boot.js?v=${h(boot)}`);
    expect(html).toContain(`/assets/img/a.webp?v=${h("IMG")}`);
    const css = fs.readFileSync(path.join(dir, "public/assets/site.css"), "utf8");
    expect(html).toContain(`/assets/site.css?v=${h(css)}`);

    const after = stampAssets({ cwd: dir, root: "public", derivedConstants: consts });
    expect(after.status).toBe("PASS");
    expect(after.changes).toEqual([]);
    expect(after.referencesGraded).toBe(5);
    expect(after.constantsGraded).toBe(1);

    // A locale change moves the constant, which moves boot.js, which moves index.html.
    fs.writeFileSync(path.join(dir, "public/locales/en/common.json"), '{"a":"c"}');
    const drift = stampAssets({ cwd: dir, root: "public", derivedConstants: consts });
    expect(drift.changes.map((c) => c.target).sort()).toEqual(["/assets/boot.js", "LOCALE_VERSION"]);
  });

  it("reports missing targets and refuses a degenerate sample", () => {
    const missing = site({ "public/_headers": HEADERS, "public/index.html": '<script src="/assets/gone.js?v=1"></script>' });
    const res = stampAssets({ cwd: missing, root: "public" });
    expect(res.exitCode).toBe(2);
    expect(res.missingTargets).toEqual([{ file: "public/index.html", target: "/assets/gone.js" }]);

    const none = site({ "public/_headers": HEADERS, "public/index.html": "<p>no assets</p>" });
    expect(stampAssets({ cwd: none, root: "public" }).status).toBe("INCONCLUSIVE");
  });

  it("returns INCONCLUSIVE instead of looping on a reference cycle", () => {
    const dir = site({
      "public/_headers": HEADERS,
      "public/index.html": '<script src="/assets/a.js"></script>',
      "public/assets/a.js": 'import "/assets/b.js";',
      "public/assets/b.js": 'import "/assets/a.js";',
    });
    const res = stampAssets({ cwd: dir, root: "public", write: false });
    expect(res.status).toBe("INCONCLUSIVE");
    expect(res.exitCode).toBe(2);
  });

  it("CLI check exits 1 on stale stamps and 0 after stamping", () => {
    const dir = site({
      "public/_headers": HEADERS,
      "public/index.html": '<script src="/assets/app.js?v=9.9.9"></script>',
      "public/assets/app.js": "console.log(1)",
    });
    expect(runAssetStampCli(["--cwd", dir, "--root", "public", "--check"])).toBe(1);
    expect(runAssetStampCli(["--cwd", dir, "--root", "public"])).toBe(0);
    expect(runAssetStampCli(["--cwd", dir, "--root", "public", "--check"])).toBe(0);
    expect(runAssetStampCli(["--cwd", dir, "--root", "public", "--const", "bad"])).toBe(2);
  });
});
