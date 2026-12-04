import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import zlib from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  WI_I18N_VERSION,
  createI18n,
  getDefaultI18n,
  initI18n,
  interpolate,
  normalizeLocale,
  resolveInitialLocale,
  sanitizeLocalizedHtml,
  t,
  tHtml,
  type LocaleMeta,
} from "../src/i18n.js";

const SIX_LOCALES: readonly LocaleMeta[] = [
  { id: "en", bcp47: "en-US", nativeLabel: "English", shortLabel: "EN" },
  { id: "zh", bcp47: "zh-CN", nativeLabel: "简体中文", shortLabel: "中文", aliases: ["zh-hans", "zh-sg"] },
  { id: "es", bcp47: "es-ES", nativeLabel: "Español", shortLabel: "ES" },
  { id: "fr", bcp47: "fr-FR", nativeLabel: "Français", shortLabel: "FR" },
  { id: "ja", bcp47: "ja-JP", nativeLabel: "日本語", shortLabel: "JA" },
  { id: "ko", bcp47: "ko-KR", nativeLabel: "한국어", shortLabel: "KO" },
];

describe("wi-web-kit/i18n pure helpers", () => {
  it("normalizes all 6 locales including regional subtags and aliases", () => {
    expect(normalizeLocale("en-GB", SIX_LOCALES, "en")).toBe("en");
    expect(normalizeLocale("zh-CN", SIX_LOCALES, "en")).toBe("zh");
    expect(normalizeLocale("zh-Hans-SG", SIX_LOCALES, "en")).toBe("zh");
    expect(normalizeLocale("zh-TW", SIX_LOCALES, "en")).toBe("zh");
    expect(normalizeLocale("es-MX", SIX_LOCALES, "en")).toBe("es");
    expect(normalizeLocale("fr-CA", SIX_LOCALES, "en")).toBe("fr");
    expect(normalizeLocale("ja", SIX_LOCALES, "en")).toBe("ja");
    expect(normalizeLocale("ko-KR", SIX_LOCALES, "en")).toBe("ko");
    expect(normalizeLocale("de-DE", SIX_LOCALES, "en")).toBe("en");
    expect(normalizeLocale("", SIX_LOCALES, "en")).toBe("en");
  });

  it("resolves initial locale with strict precedence: url > storage > navigator > default", () => {
    expect(
      resolveInitialLocale({
        urlSearch: "?audience=brand&lang=ja",
        storageValue: "fr",
        navigatorLanguages: ["ko-KR"],
        locales: SIX_LOCALES,
        defaultLocale: "en",
      }),
    ).toEqual({ locale: "ja", source: "url" });

    expect(
      resolveInitialLocale({
        urlSearch: "?audience=brand",
        storageValue: "fr",
        navigatorLanguages: ["ko-KR"],
        locales: SIX_LOCALES,
        defaultLocale: "en",
      }),
    ).toEqual({ locale: "fr", source: "storage" });

    expect(
      resolveInitialLocale({
        urlSearch: "",
        storageValue: null,
        navigatorLanguages: ["de-DE", "es-MX"],
        locales: SIX_LOCALES,
        defaultLocale: "en",
      }),
    ).toEqual({ locale: "es", source: "navigator" });

    expect(
      resolveInitialLocale({
        urlSearch: "?lang=unknown",
        storageValue: null,
        navigatorLanguages: ["pt-BR"],
        locales: SIX_LOCALES,
        defaultLocale: "en",
      }),
    ).toEqual({ locale: "en", source: "default" });
  });

  it("interpolates placeholders safely without regex backreference injection", () => {
    expect(interpolate("Hello {{name}}, {{count}} drops", { name: "$& $1", count: 6 })).toBe(
      "Hello $& $1, 6 drops",
    );
    expect(interpolate("Safe {{ val }}", { val: "<img onerror=alert(1)>" }, true)).toBe(
      "Safe &lt;img onerror=alert(1)&gt;",
    );
  });

  it("sanitizes localized HTML by keeping allowlisted inline tags and stripping XSS vectors", () => {
    const dirty =
      '<span class="text-accent" onclick="alert(1)">Hello</span><script>evil()</script><a href="javascript:alert(2)" target="_blank">Bad</a><a href="mailto:hello@example.com">Mail</a><img src=x onerror=alert(3)>';
    const clean = sanitizeLocalizedHtml(dirty);
    expect(clean).toContain('<span class="text-accent">Hello</span>');
    expect(clean).toContain('<a href="mailto:hello@example.com">Mail</a>');
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("javascript:");
    expect(clean).not.toContain("<img");
  });
});

describe("wi-web-kit/i18n client runtime", () => {
  const memStorage = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => (memStorage.has(k) ? memStorage.get(k)! : null),
    setItem: (k: string, v: string) => {
      memStorage.set(k, String(v));
    },
    removeItem: (k: string) => {
      memStorage.delete(k);
    },
    clear: () => {
      memStorage.clear();
    },
  };

  beforeEach(() => {
    memStorage.clear();
    Object.defineProperty(window, "localStorage", {
      value: mockLocalStorage,
      configurable: true,
    });
    window.history.replaceState({ existing: "keep-me" }, "", "/?audience=brand#register");
    document.documentElement.setAttribute("lang", "en");
    document.documentElement.setAttribute("data-i18n-title", "home:meta.title");
    document.documentElement.setAttribute("data-i18n-description", "home:meta.description");
    document.title = "English Title";
    document.head.innerHTML = '<meta name="description" content="English Description" />';
    document.body.innerHTML = `
      <div data-lang-switcher>
        <button type="button" aria-haspopup="listbox" aria-expanded="false">
          <span data-lang-current>EN</span>
        </button>
        <ul role="listbox" hidden>
          <li role="option" tabindex="-1" data-lang-option="en" aria-selected="true">English</li>
          <li role="option" tabindex="-1" data-lang-option="zh" aria-selected="false">简体中文</li>
          <li role="option" tabindex="-1" data-lang-option="es" aria-selected="false">Español</li>
          <li role="option" tabindex="-1" data-lang-option="fr" aria-selected="false">Français</li>
          <li role="option" tabindex="-1" data-lang-option="ja" aria-selected="false">日本語</li>
          <li role="option" tabindex="-1" data-lang-option="ko" aria-selected="false">한국어</li>
        </ul>
      </div>
      <h1 data-i18n="home:hero.title">Original English Hero</h1>
      <p data-i18n-html="home:hero.lead" data-i18n-params='{"brand":"Solis"}'>Original <strong>English</strong></p>
      <input data-i18n-attr="placeholder:common:search.placeholder" placeholder="Search domains" />
    `;
  });

  const resources = {
    en: {
      common: {
        search: { placeholder: "Search domains" },
        slots_one: "{{count}} slot left",
        slots_other: "{{count}} slots left",
        only_in_en: "Fallback English value",
      },
      home: {
        meta: { title: "English Title", description: "English Description" },
        hero: {
          title: "Original English Hero",
          lead: 'Welcome <span class="text-accent">{{brand}}</span>',
        },
      },
    },
    zh: {
      common: {
        search: { placeholder: "输入域名查询" },
        slots_other: "剩余 {{count}} 个名额",
      },
      home: {
        meta: { title: "中文标题", description: "中文简介" },
        hero: {
          title: "中文主标题",
          lead: '欢迎 <span class="text-accent">{{brand}}</span><script>alert(1)</script>',
        },
      },
    },
    es: {
      common: {
        search: { placeholder: "Buscar dominios" },
        slots_one: "Queda {{count}} plaza",
        slots_other: "Quedan {{count}} plazas",
      },
      home: {
        meta: { title: "Título ES", description: "Descripción ES" },
        hero: { title: "Hero ES", lead: 'Hola <strong>{{brand}}</strong>' },
      },
    },
    fr: {
      common: {
        search: { placeholder: "Rechercher" },
        slots_one: "{{count}} place",
        slots_other: "{{count}} places",
      },
      home: {
        meta: { title: "Titre FR", description: "Desc FR" },
        hero: { title: "Hero FR", lead: "Bonjour <em>{{brand}}</em>" },
      },
    },
    ja: {
      common: {
        search: { placeholder: "ドメイン検索" },
        slots_other: "残り{{count}}枠",
      },
      home: {
        meta: { title: "日本語タイトル", description: "日本語説明" },
        hero: { title: "日本語ヒーロー", lead: "ようこそ <strong>{{brand}}</strong>" },
      },
    },
    ko: {
      common: {
        search: { placeholder: "도메인 검색" },
        slots_other: "남은 자리 {{count}}개",
      },
      home: {
        meta: { title: "한국어 제목", description: "한국어 설명" },
        hero: { title: "한국어 히어로", lead: "환영합니다 <strong>{{brand}}</strong>" },
      },
    },
  };

  it("performs 0 fetches on default English loadPath boot and restores English snapshot after switching", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const m = url.match(/\/locales\/([^/]+)\/([^/.]+)\.json/);
      const dict = m ? (resources as Record<string, Record<string, unknown>>)[m[1]]?.[m[2]] : null;
      return new Response(JSON.stringify(dict ?? {}), { status: dict ? 200 : 404 });
    });

    const onLocaleChange = vi.fn();
    const i18n = createI18n({
      locales: SIX_LOCALES,
      defaultLocale: "en",
      namespaces: ["common", "home"],
      loadPath: "/locales/{{lng}}/{{ns}}.json",
      storageKey: "app_lang",
      fetchImpl: fetchMock as unknown as typeof fetch,
      onLocaleChange,
    });

    const initial = await i18n.init(document);
    expect(initial).toBe("en");
    expect(fetchMock).toHaveBeenCalledTimes(0);
    expect(document.querySelector("h1")?.textContent).toBe("Original English Hero");

    // Switch to zh via user action -> fetches zh namespaces, updates DOM, preserves query/hash/history.state
    await i18n.setLocale("zh", { source: "user" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(document.documentElement.getAttribute("lang")).toBe("zh-CN");
    expect(document.title).toBe("中文标题");
    expect(document.querySelector("h1")?.textContent).toBe("中文主标题");
    expect(document.querySelector("p")?.innerHTML).toBe('欢迎 <span class="text-accent">Solis</span>');
    expect(document.querySelector("input")?.getAttribute("placeholder")).toBe("输入域名查询");
    expect(window.location.search).toContain("audience=brand");
    expect(window.location.search).toContain("lang=zh");
    expect(window.location.hash).toBe("#register");
    expect(window.history.state).toMatchObject({ existing: "keep-me", lang: "zh" });
    expect(window.localStorage.getItem("app_lang")).toBe("zh");
    expect(onLocaleChange).toHaveBeenCalledWith({ from: "en", to: "zh", source: "user" });

    // Switch back to en -> restores English snapshot without extra network fetch and strips ?lang
    await i18n.setLocale("en", { source: "user" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(document.querySelector("h1")?.textContent).toBe("Original English Hero");
    expect(window.location.search).toBe("?audience=brand");
    expect(window.location.hash).toBe("#register");
    i18n.destroy();
  });

  it("handles pluralization across all 6 locales, missing-key fallback, popstate, switcher clicks, and debug HUD", async () => {
    const i18n = createI18n({
      locales: SIX_LOCALES,
      defaultLocale: "en",
      namespaces: ["common", "home"],
      resources,
    });
    await i18n.init(document);

    expect(i18n.t("common:slots", { count: 1 })).toBe("1 slot left");
    expect(i18n.t("common:slots", { count: 5 })).toBe("5 slots left");

    // Click switcher option -> ja
    const jaOpt = document.querySelector<HTMLElement>('[data-lang-option="ja"]');
    jaOpt?.click();
    await new Promise((r) => setTimeout(r, 10));
    expect(i18n.getLocale()).toBe("ja");
    expect(i18n.t("common:slots", { count: 3 })).toBe("残り3枠");
    expect(document.querySelector("[data-lang-current]")?.textContent).toBe("JA");

    // Missing key falls back to default en and records in diagnostics
    expect(i18n.t("common:only_in_en")).toBe("Fallback English value");
    const diag = i18n.getDiagnostics();
    expect(diag.fallbackHits).toBe(1);
    expect(diag.missingKeys).toHaveLength(1);
    expect(diag.missingKeys[0]).toMatchObject({ locale: "ja", namespace: "common", key: "only_in_en", fellBackToDefault: true });

    // Test es, fr, ko pluralization
    await i18n.setLocale("es");
    expect(i18n.t("common:slots", { count: 1 })).toBe("Queda 1 plaza");
    expect(i18n.t("common:slots", { count: 4 })).toBe("Quedan 4 plazas");

    await i18n.setLocale("fr");
    expect(i18n.t("common:slots", { count: 1 })).toBe("1 place");
    expect(i18n.t("common:slots", { count: 4 })).toBe("4 places");

    await i18n.setLocale("ko");
    expect(i18n.t("common:slots", { count: 2 })).toBe("남은 자리 2개");
    expect(i18n.formatNumber(1234)).toContain("1,234");
    expect(i18n.formatDate("2026-11-28T00:00:00Z")).toBeTruthy();

    // Popstate restores locale from URL
    window.history.replaceState({}, "", "/?lang=zh");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await new Promise((r) => setTimeout(r, 10));
    expect(i18n.getLocale()).toBe("zh");

    // Debug HUD mounts & cleans up cleanly
    const unmountHud = i18n.mountDebugHud(true);
    expect(document.querySelector('[data-wi-i18n-hud="1"]')).toBeTruthy();
    expect((window as unknown as Record<string, unknown>).__WI_I18N__).toBeTruthy();
    unmountHud();
    expect(document.querySelector('[data-wi-i18n-hud="1"]')).toBeNull();

    i18n.destroy();
  });

  it("restores default en on browser Back popstate from ?lang=es to clean / without localStorage override", async () => {
    window.history.replaceState({ existing: "keep-me" }, "", "/");
    const i18n = createI18n({
      locales: SIX_LOCALES,
      defaultLocale: "en",
      namespaces: ["common", "home"],
      storageKey: "app_lang",
      resources,
    });

    await i18n.init(document);
    expect(i18n.getLocale()).toBe("en");
    // init() stamps resolved locale onto history.state while preserving existing state & clean URL
    expect(window.location.pathname + window.location.search).toBe("/");
    expect(window.history.state).toEqual({ existing: "keep-me", lang: "en" });

    // User switches to Spanish -> pushes ?lang=es and persists "es" in localStorage
    await i18n.setLocale("es", { source: "user" });
    expect(i18n.getLocale()).toBe("es");
    expect(window.location.search).toBe("?lang=es");
    expect(window.localStorage.getItem("app_lang")).toBe("es");
    expect(document.querySelector("h1")?.textContent).toBe("Hero ES");

    // Browser Back to clean / (with stamped state.lang="en", while localStorage still holds "es")
    window.history.replaceState({ existing: "keep-me", lang: "en" }, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate", { state: { existing: "keep-me", lang: "en" } }));
    await new Promise((r) => setTimeout(r, 10));
    expect(i18n.getLocale()).toBe("en");
    expect(document.querySelector("h1")?.textContent).toBe("Original English Hero");
    expect(window.localStorage.getItem("app_lang")).toBe("en");

    // Switch to fr, then Back to bare / with null history state -> still restores default "en" (never localStorage "fr")
    await i18n.setLocale("fr", { source: "user" });
    expect(window.localStorage.getItem("app_lang")).toBe("fr");
    window.history.replaceState(null, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
    await new Promise((r) => setTimeout(r, 10));
    expect(i18n.getLocale()).toBe("en");
    expect(document.querySelector("h1")?.textContent).toBe("Original English Hero");
    expect(window.localStorage.getItem("app_lang")).toBe("en");

    // Browser Forward back to ?lang=es -> restores "es"
    window.history.replaceState({ existing: "keep-me", lang: "es" }, "", "/?lang=es");
    window.dispatchEvent(new PopStateEvent("popstate", { state: { existing: "keep-me", lang: "es" } }));
    await new Promise((r) => setTimeout(r, 10));
    expect(i18n.getLocale()).toBe("es");
    expect(window.localStorage.getItem("app_lang")).toBe("es");

    i18n.destroy();
  });

  it("enforces cookie precedence (url > cookie > storage > navigator > default) and syncs cookie on init, setLocale, and popstate", async () => {
    expect(
      resolveInitialLocale({
        urlSearch: "?lang=ja",
        cookieValue: "zh",
        storageValue: "fr",
        navigatorLanguages: ["ko-KR"],
        locales: SIX_LOCALES,
        defaultLocale: "en",
      }),
    ).toEqual({ locale: "ja", source: "url" });

    expect(
      resolveInitialLocale({
        urlSearch: "",
        cookieValue: "zh",
        storageValue: "fr",
        navigatorLanguages: ["ko-KR"],
        locales: SIX_LOCALES,
        defaultLocale: "en",
      }),
    ).toEqual({ locale: "zh", source: "cookie" });

    // Capture document.cookie reads/writes cleanly on the real jsdom document
    const writtenCookies: string[] = [];
    let cookieJar = "other=1; dr_lang=fr";
    const cookieGetSpy = vi.spyOn(document, "cookie", "get").mockImplementation(() => cookieJar);
    const cookieSetSpy = vi.spyOn(document, "cookie", "set").mockImplementation((val: string) => {
      writtenCookies.push(val);
      const pair = val.split(";")[0];
      const eq = pair.indexOf("=");
      const k = pair.slice(0, eq).trim();
      const v = pair.slice(eq + 1).trim();
      const parts = cookieJar
        .split(";")
        .map((p) => p.trim())
        .filter((p) => p && !p.startsWith(`${k}=`));
      parts.push(`${k}=${v}`);
      cookieJar = parts.join("; ");
    });

    try {
      window.history.replaceState({}, "", "/");
      window.localStorage.setItem("dr_lang", "ko");

      const i18n = createI18n({
        locales: SIX_LOCALES,
        defaultLocale: "en",
        namespaces: ["common", "home"],
        storageKey: "dr_lang",
        cookieName: "dr_lang",
        cookieMaxAgeDays: 90,
        cookieSameSite: "Strict",
        resources,
      });

      const booted = await i18n.init(document);
      // Cookie ("fr") beats localStorage ("ko") when URL has no ?lang=
      expect(booted).toBe("fr");
      expect(writtenCookies.at(-1)).toBe("dr_lang=fr; Path=/; Max-Age=7776000; SameSite=Strict");

      await i18n.setLocale("zh", { source: "user" });
      expect(writtenCookies.at(-1)).toBe("dr_lang=zh; Path=/; Max-Age=7776000; SameSite=Strict");
      expect(window.localStorage.getItem("dr_lang")).toBe("zh");

      // Browser Back popstate updates cookie alongside localStorage
      window.history.replaceState({ lang: "en" }, "", "/");
      window.dispatchEvent(new PopStateEvent("popstate", { state: { lang: "en" } }));
      await new Promise((r) => setTimeout(r, 10));
      expect(i18n.getLocale()).toBe("en");
      expect(writtenCookies.at(-1)).toBe("dr_lang=en; Path=/; Max-Age=7776000; SameSite=Strict");

      i18n.destroy();

      // Default cookieName=false writes 0 cookies
      writtenCookies.length = 0;
      cookieJar = "";
      const noCookieClient = createI18n({
        locales: SIX_LOCALES,
        defaultLocale: "en",
        namespaces: ["common"],
        resources,
      });
      await noCookieClient.init(document);
      await noCookieClient.setLocale("zh", { source: "user" });
      expect(writtenCookies).toEqual([]);
      noCookieClient.destroy();

      // SameSite=None automatically appends ; Secure
      window.history.replaceState({}, "", "/");
      window.localStorage.clear();
      const noneClient = createI18n({
        locales: SIX_LOCALES,
        defaultLocale: "en",
        namespaces: ["common"],
        cookieName: "dr_lang",
        cookieSameSite: "None",
        resources,
      });
      await noneClient.init(document);
      expect(writtenCookies.at(-1)).toBe("dr_lang=en; Path=/; Max-Age=31536000; SameSite=None; Secure");
      noneClient.destroy();
    } finally {
      cookieGetSpy.mockRestore();
      cookieSetSpy.mockRestore();
    }
  });

  it("supports top-level initI18n/t/tHtml helpers and builds classic IIFE bundle <= 7.0 KB gzipped exposing window.WiI18n", async () => {
    window.history.replaceState({}, "", "/");
    expect(t("common:missing", { defaultValue: "Fallback {{n}}", n: 2 })).toBe("Fallback 2");

    const client = await initI18n(
      {
        locales: SIX_LOCALES,
        defaultLocale: "en",
        namespaces: ["common", "home"],
        resources,
      },
      document,
    );
    expect(getDefaultI18n()).toBe(client);
    expect(t("common:slots", { count: 1 })).toBe("1 slot left");
    expect(tHtml("home:hero.lead", { brand: "DocRemaster" })).toBe(
      'Welcome <span class="text-accent">DocRemaster</span>',
    );
    client.destroy();
    expect(getDefaultI18n()).toBeNull();

    // Verify built lib/i18n-standalone.iife.js artifact directly
    const iifePath = path.resolve(process.cwd(), "lib", "i18n-standalone.iife.js");
    expect(fs.existsSync(iifePath)).toBe(true);
    const raw = fs.readFileSync(iifePath);
    const gzBytes = zlib.gzipSync(raw, { level: 9 }).byteLength;
    expect(gzBytes).toBeLessThanOrEqual(7 * 1024);

    const sandbox: Record<string, unknown> = {
      URLSearchParams,
      Intl,
      encodeURIComponent,
      decodeURIComponent,
      setTimeout,
      clearTimeout,
      location: { pathname: "/", search: "", hash: "", protocol: "http:" },
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(raw.toString("utf8"), sandbox);

    const api = sandbox.WiI18n as Record<string, unknown>;
    expect(api).toBeTruthy();
    expect(api.WI_I18N_VERSION).toBe(WI_I18N_VERSION);
    expect(typeof api.createI18n).toBe("function");
    expect(typeof api.initI18n).toBe("function");
    expect(typeof api.t).toBe("function");
    expect(typeof api.tHtml).toBe("function");
    expect(typeof api.normalizeLocale).toBe("function");
    expect(typeof api.resolveInitialLocale).toBe("function");

    const inst = (api.createI18n as typeof createI18n)({
      locales: SIX_LOCALES,
      defaultLocale: "en",
      namespaces: ["common"],
      resources,
    });
    await inst.init();
    expect(inst.t("common:slots", { count: 3 })).toBe("3 slots left");
    inst.destroy();
  });
});
