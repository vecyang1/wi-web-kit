// @vitest-environment node
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import {
  D1RequestLogStore,
  MemoryRequestLogStore,
  REQUEST_LOGS_D1_DDL,
  buildRequestLogOtlpPayload,
  classifyStatusClass,
  createHyperdxRequestLogSink,
  createRequestLoggerMiddleware,
  createRequestLogsHandlers,
  createRequestLogsMcpTools,
  decodeRequestLogCursor,
  defaultResolveRequestLogActor,
  encodeRequestLogCursor,
  extractRequestLogErrorInfo,
  formatRequestLogCaller,
  getRequestLogsD1Ddl,
  getRequestLogsD1DdlStatements,
  renderRequestLogsViewHtml,
  resolveDefaultFixHint,
  sanitizeRequestLogDetail,
  sanitizeRequestLogValue,
  sanitizeUserAgent,
  scrubRequestLogString,
  type D1DatabaseLike,
  type D1PreparedStatementLike,
  type RequestLogEntry,
  type RequestLogStore,
} from "../src/request-logs.js";

// ---------------------------------------------------------------------------
// node:sqlite D1 shim
// ---------------------------------------------------------------------------

interface SqliteStatement {
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number | bigint };
}
interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
}

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: new (path: string) => SqliteDatabase };

class ShimStatement implements D1PreparedStatementLike {
  constructor(
    private readonly db: SqliteDatabase,
    readonly sql: string,
    readonly params: unknown[] = [],
  ) {}
  bind(...values: unknown[]): ShimStatement {
    return new ShimStatement(this.db, this.sql, values.map((v) => (v === undefined ? null : v)));
  }
  execute(): { results?: unknown[]; meta?: { changes?: number } } {
    const stmt = this.db.prepare(this.sql);
    if (/^\s*SELECT/i.test(this.sql)) {
      return { results: stmt.all(...this.params).map((r) => ({ ...(r as object) })) };
    }
    const info = stmt.run(...this.params);
    return { results: [], meta: { changes: Number(info.changes) } };
  }
  async run(): Promise<unknown> {
    return this.execute();
  }
  async all(): Promise<{ results?: unknown[] }> {
    return this.execute();
  }
}

class ShimD1 implements D1DatabaseLike {
  readonly db: SqliteDatabase;
  batchCalls = 0;
  prepareCalls = 0;
  lastSql: string[] = [];
  constructor() {
    this.db = new DatabaseSync(":memory:");
  }
  prepare(sql: string): ShimStatement {
    this.prepareCalls += 1;
    return new ShimStatement(this.db, sql);
  }
  async batch(statements: D1PreparedStatementLike[]) {
    this.batchCalls += 1;
    this.lastSql = statements.map((s) => (s as ShimStatement).sql);
    this.db.exec("BEGIN");
    try {
      const out = statements.map((s) => (s as ShimStatement).execute());
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const BASE_TIME = Date.parse("2026-12-20T00:00:00.000Z");

function makeEntry(i: number, overrides: Partial<RequestLogEntry> = {}): RequestLogEntry {
  const status = overrides.status ?? (i % 5 === 0 ? 500 : i % 3 === 0 ? 404 : 200);
  return {
    id: `log_${String(i).padStart(4, "0")}`,
    request_id: `req-${String(i).padStart(8, "0")}`,
    created_at: new Date(BASE_TIME + i * 60_000).toISOString(),
    method: i % 2 === 0 ? "GET" : "POST",
    path: `/api/items/${i}`,
    route: "/api/items/:id",
    status,
    status_class: classifyStatusClass(status),
    duration_ms: 10 + i,
    error_code: status >= 500 ? "internal_server_error" : status === 404 ? "not_found" : null,
    fix_hint: null,
    source: i % 4 === 0 ? "mcp" : "api",
    actor_type: "api_key",
    actor_name: "ci-bot",
    api_key_id: i % 2 === 0 ? "key_even" : "key_odd",
    api_key_name: "CI",
    tenant_scope: i % 3 === 0 ? "brand-a" : i % 3 === 1 ? "brand-b" : null,
    mcp_tool: i % 4 === 0 ? "list_conversations" : null,
    user_agent: "vitest",
    detail: { idx: i },
    ...overrides,
  };
}

async function seed(store: RequestLogStore, count: number): Promise<RequestLogEntry[]> {
  const entries: RequestLogEntry[] = [];
  for (let i = 1; i <= count; i += 1) {
    const e = makeEntry(i);
    entries.push(e);
    await store.insert(e);
  }
  return entries;
}

async function makeD1Store(tenantColumn?: string) {
  const d1 = new ShimD1();
  const store = new D1RequestLogStore(d1, {
    tenantColumn,
    now: () => BASE_TIME + 100 * 60_000,
  });
  await store.ensureSchema();
  d1.batchCalls = 0;
  return { d1, store };
}

type StoreFactory = () => Promise<{ store: RequestLogStore; d1?: ShimD1 }>;

const storeFactories: Array<[string, StoreFactory]> = [
  ["MemoryRequestLogStore", async () => ({ store: new MemoryRequestLogStore({ now: () => BASE_TIME + 100 * 60_000 }) })],
  ["D1RequestLogStore(tenant_scope)", async () => makeD1Store()],
  ["D1RequestLogStore(brand_slug)", async () => makeD1Store("brand_slug")],
];

function makeContext(
  request: Request,
  next: () => Promise<Response>,
  data: Record<string, unknown> = {},
): { request: Request; next: () => Promise<Response>; waitUntil: (p: Promise<unknown>) => void; data: Record<string, unknown>; pending: Promise<unknown>[] } {
  const pending: Promise<unknown>[] = [];
  return {
    request,
    next,
    data,
    pending,
    waitUntil: (p) => {
      pending.push(p);
    },
  };
}

// ---------------------------------------------------------------------------
// Sanitization
// ---------------------------------------------------------------------------

describe("wi-web-kit/request-logs sanitization", () => {
  it("redacts sensitive keys and scrubs emails, bearer tokens, API keys, JWTs, and binary", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const out = sanitizeRequestLogValue({
      password: "hunter2",
      Authorization: "Bearer abc",
      apiKey: "x",
      api_key: "x",
      session_cookie: "c",
      nested: {
        note: `contact owner@example.com with Bearer abc.def.ghi token shk_live_ABCDEF123456 and as_abcdefghijklmnop and sk-proj-abcdefghijklmnopqrst and ${jwt}`,
        image: "data:image/png;base64,AAAA",
        blob: "A".repeat(200),
      },
      list: Array.from({ length: 25 }, (_, i) => i),
    }) as Record<string, any>;
    expect(out.password).toBe("[redacted]");
    expect(out.Authorization).toBe("[redacted]");
    expect(out.apiKey).toBe("[redacted]");
    expect(out.api_key).toBe("[redacted]");
    expect(out.session_cookie).toBe("[redacted]");
    const note = out.nested.note as string;
    expect(note).not.toContain("owner@example.com");
    expect(note).toContain("[email]");
    expect(note).toContain("Bearer [redacted]");
    expect(note).not.toMatch(/shk_live_|as_abcdefghijkl|sk-proj-|eyJhbGci/);
    expect(out.nested.image).toBe("[binary]");
    expect(out.nested.blob).toBe("[binary]");
    expect(out.list).toHaveLength(21);
    expect(out.list[20]).toBe("[+5 more]");
  });

  it("caps detail JSON at ~2 KB and user agents at 160 chars", () => {
    const big = Object.fromEntries(Array.from({ length: 35 }, (_, i) => [`k${i}`, "v".repeat(100)]));
    const detail = sanitizeRequestLogDetail(big)!;
    expect(detail._truncated).toBe(true);
    expect(JSON.stringify(detail).length).toBeLessThanOrEqual(2048);
    expect(sanitizeRequestLogDetail({})).toBeNull();
    expect(sanitizeRequestLogDetail({ ok: 1 })).toEqual({ ok: 1 });
    const ua = sanitizeUserAgent(`Mozilla/5.0 ${"x".repeat(400)} me@example.com`)!;
    expect(ua.length).toBeLessThanOrEqual(160);
    expect(sanitizeUserAgent(null)).toBeNull();
    expect(scrubRequestLogString("ping me@example.com")).toBe("ping [email]");
  });

  it("classifies status classes and resolves default fix hints", () => {
    expect(classifyStatusClass(204)).toBe("2xx");
    expect(classifyStatusClass(302)).toBe("3xx");
    expect(classifyStatusClass(401)).toBe("4xx");
    expect(classifyStatusClass(503)).toBe("5xx");
    expect(classifyStatusClass(Number.NaN)).toBe("5xx");
    for (const code of [
      "missing_api_key",
      "invalid_api_key",
      "api_key_revoked",
      "insufficient_api_key_scope",
      "tenant_scope_forbidden",
      "viewer_read_only",
      "invalid_hmac_signature",
      "rate_limit_exceeded",
      "not_found",
      "internal_server_error",
      "automation_owner_blocked",
      "conversation_conflict",
    ]) {
      expect(resolveDefaultFixHint(code)).toBeTruthy();
      expect(resolveDefaultFixHint(code, { locale: "zh" })).toBeTruthy();
    }
    expect(resolveDefaultFixHint("unknown_code")).toBeNull();
    expect(resolveDefaultFixHint("not_found", { overrides: { not_found: "custom" } })).toBe("custom");
  });

  it("extracts error codes, fixes, and JSON-RPC errors from bodies", () => {
    expect(extractRequestLogErrorInfo({ error: "invalid_hmac_signature", fix: "re-sign" })).toMatchObject({
      error_code: "invalid_hmac_signature",
      fix: "re-sign",
    });
    expect(extractRequestLogErrorInfo({ error: { code: "rate_limit_exceeded", message: "slow down" } })).toMatchObject({
      error_code: "rate_limit_exceeded",
      message: "slow down",
    });
    expect(
      extractRequestLogErrorInfo({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "bad params" } }),
    ).toMatchObject({ error_code: "jsonrpc_n32602", jsonrpc_error_code: -32602 });
    expect(
      extractRequestLogErrorInfo({
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32000, message: "x", data: { error_code: "insufficient_api_key_scope", fix: "use admin" } },
      }),
    ).toMatchObject({ error_code: "insufficient_api_key_scope", fix: "use admin" });
    expect(extractRequestLogErrorInfo({ error: "Something long and human readable" }).error_code).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// DDL
// ---------------------------------------------------------------------------

describe("wi-web-kit/request-logs DDL", () => {
  it("exports default DDL with the table and five indexes", () => {
    expect(REQUEST_LOGS_D1_DDL).toContain("CREATE TABLE IF NOT EXISTS api_request_logs");
    expect(REQUEST_LOGS_D1_DDL).toContain("tenant_scope TEXT");
    for (const idx of [
      "idx_api_request_logs_created",
      "idx_api_request_logs_req_id",
      "idx_api_request_logs_tenant_created",
      "idx_api_request_logs_key_created",
      "idx_api_request_logs_status_created",
    ]) {
      expect(REQUEST_LOGS_D1_DDL).toContain(idx);
    }
    expect(getRequestLogsD1DdlStatements()).toHaveLength(6);
  });

  it("supports a custom tenant column and rejects unsafe identifiers", () => {
    const ddl = getRequestLogsD1Ddl({ tenantColumn: "brand_slug" });
    expect(ddl).toContain("brand_slug TEXT");
    expect(ddl).toContain("ON api_request_logs (brand_slug, created_at DESC)");
    expect(ddl).not.toContain("tenant_scope");
    expect(() => getRequestLogsD1Ddl({ tenantColumn: "x; DROP TABLE y" })).toThrow(/invalid tenantColumn/);
    expect(() => getRequestLogsD1Ddl({ tenantColumn: "status" })).toThrow(/invalid tenantColumn/);
    expect(() => new D1RequestLogStore(new ShimD1(), { tenantColumn: "bad-name" })).toThrow();
  });

  it("applies cleanly to SQLite twice (idempotent)", async () => {
    const d1 = new ShimD1();
    d1.db.exec(getRequestLogsD1Ddl({ tenantColumn: "brand_slug" }));
    d1.db.exec(getRequestLogsD1Ddl({ tenantColumn: "brand_slug" }));
    const cols = (d1.db.prepare("PRAGMA table_info(api_request_logs)").all() as Array<{ name: string }>).map(
      (c) => c.name,
    );
    expect(cols).toContain("brand_slug");
    expect(cols).not.toContain("tenant_scope");
  });
});

// ---------------------------------------------------------------------------
// Store contract (memory + D1 with both tenant columns)
// ---------------------------------------------------------------------------

describe.each(storeFactories)("%s contract", (_label, factory) => {
  it("lists newest first with cursor pagination covering every row exactly once", async () => {
    const { store } = await factory();
    await seed(store, 23);
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await store.list({ limit: 5, cursor });
      expect(page.object).toBe("list");
      expect(page.counts.total).toBe(23);
      seen.push(...page.data.map((e) => e.id));
      cursor = page.next_cursor;
      expect(page.has_more).toBe(Boolean(cursor));
      pages += 1;
    } while (cursor && pages < 10);
    expect(pages).toBe(5);
    expect(seen).toHaveLength(23);
    expect(new Set(seen).size).toBe(23);
    expect(seen[0]).toBe("log_0023");
    expect(seen[22]).toBe("log_0001");
  });

  it("applies every filter and aggregates counts", async () => {
    const { store } = await factory();
    const all = await seed(store, 30);
    const expectIds = async (query: Parameters<RequestLogStore["list"]>[0], predicate: (e: RequestLogEntry) => boolean) => {
      const res = await store.list({ limit: 200, ...query });
      const expected = all.filter(predicate).map((e) => e.id).sort().reverse();
      expect(res.data.map((e) => e.id)).toEqual(expected);
      expect(res.counts.total).toBe(expected.length);
    };
    await expectIds({ status: 404 }, (e) => e.status === 404);
    await expectIds({ status_class: "5xx" }, (e) => e.status_class === "5xx");
    await expectIds({ method: "post" }, (e) => e.method === "POST");
    await expectIds({ route: "/api/items/:id" }, () => true);
    await expectIds({ error_code: "not_found" }, (e) => e.error_code === "not_found");
    await expectIds({ api_key_id: "key_even" }, (e) => e.api_key_id === "key_even");
    await expectIds({ source: "mcp" }, (e) => e.source === "mcp");
    await expectIds({ tenant_scope: "brand-a" }, (e) => e.tenant_scope === "brand-a");
    await expectIds({ q: "REQ-00000007" }, (e) => e.request_id === "req-00000007");
    await expectIds({ q: "list_conv" }, (e) => e.mcp_tool === "list_conversations");
    await expectIds({ q: "100%_" }, () => false);
    const since = new Date(BASE_TIME + 10 * 60_000).toISOString();
    const until = new Date(BASE_TIME + 20 * 60_000).toISOString();
    await expectIds({ since, until }, (e) => e.created_at >= since && e.created_at <= until);
    await expectIds({ since: "1h" }, (e) => e.created_at >= new Date(BASE_TIME + 40 * 60_000).toISOString());

    const res = await store.list({ limit: 1 });
    const c = res.counts;
    expect(c["2xx"] + c["3xx"] + c["4xx"] + c["5xx"]).toBe(30);
    expect(c["5xx"]).toBe(all.filter((e) => e.status >= 500).length);
  });

  it("enforces strict cross-tenant isolation for list and lookups", async () => {
    const { store } = await factory();
    const all = await seed(store, 12);
    const scoped = await store.list({ limit: 200, allowed_tenants: ["brand-a"] });
    expect(scoped.data.length).toBeGreaterThan(0);
    expect(scoped.data.every((e) => e.tenant_scope === "brand-a")).toBe(true);
    expect(scoped.counts.total).toBe(all.filter((e) => e.tenant_scope === "brand-a").length);

    const crossFilter = await store.list({ tenant_scope: "brand-b", allowed_tenants: ["brand-a"] });
    expect(crossFilter.data).toHaveLength(0);
    expect((await store.list({ allowed_tenants: [] })).data).toHaveLength(0);

    const foreign = all.find((e) => e.tenant_scope === "brand-b")!;
    const unscoped = all.find((e) => e.tenant_scope === null)!;
    const own = all.find((e) => e.tenant_scope === "brand-a")!;
    expect(await store.getByIdOrRequestId(foreign.id, { allowed_tenants: ["brand-a"] })).toBeNull();
    expect(await store.getByIdOrRequestId(unscoped.request_id, { allowed_tenants: ["brand-a"] })).toBeNull();
    expect((await store.getByIdOrRequestId(own.request_id, { allowed_tenants: ["brand-a"] }))?.id).toBe(own.id);
    expect((await store.getByIdOrRequestId(unscoped.id))?.tenant_scope).toBeNull();
    expect(await store.getByIdOrRequestId("missing-id")).toBeNull();
    expect(await store.getByIdOrRequestId("bad id' OR 1=1 --")).toBeNull();
  });

  it("round-trips entries with detail and rejects malformed queries", async () => {
    const { store } = await factory();
    const e = makeEntry(3, { detail: { nested: { a: 1 } }, fix_hint: "do x" });
    expect((await store.insert(e)).ok).toBe(true);
    const got = await store.getByIdOrRequestId(e.request_id);
    expect(got).toEqual(e);
    await expect(store.list({ cursor: "!!!" })).rejects.toThrow(/cursor/);
    await expect(store.list({ status_class: "6xx" as never })).rejects.toThrow(/status_class/);
    await expect(store.list({ source: "nope" as never })).rejects.toThrow(/source/);
    await expect(store.list({ since: "yesterday-ish" })).rejects.toThrow(/since/);
    await expect(store.list({ status: 42 })).rejects.toThrow(/status/);
  });

  it("prunes expired rows then overflow rows", async () => {
    const { store } = await factory();
    await seed(store, 20);
    const now = BASE_TIME + 1 * 86_400_000 + 10 * 60_000; // rows 1..9 are > 1 day old
    const res = await store.prune({ retentionDays: 1, maxRows: 5, now });
    expect(res).toEqual({ deleted_expired: 9, deleted_overflow: 6, remaining: 5 });
    const left = await store.list({ limit: 50 });
    expect(left.data.map((e) => e.id)).toEqual(["log_0020", "log_0019", "log_0018", "log_0017", "log_0016"]);
  });
});

describe("D1RequestLogStore specifics", () => {
  it("uses exactly one db.batch() per list (rows + counts) and parameterized SQL", async () => {
    const { d1, store } = await makeD1Store("brand_slug");
    await seed(store, 8);
    d1.batchCalls = 0;
    await store.list({ q: "'; DROP TABLE api_request_logs; --", allowed_tenants: ["brand-a"], status_class: "4xx" });
    expect(d1.batchCalls).toBe(1);
    expect(d1.lastSql).toHaveLength(2);
    for (const sql of d1.lastSql) {
      expect(sql).not.toContain("DROP TABLE");
      expect(sql).not.toContain("brand-a");
    }
    expect(d1.lastSql[0]).toContain("brand_slug AS tenant_scope");
    expect((await store.list({})).counts.total).toBe(8);
  });

  it("stores tenant values in the custom column", async () => {
    const { d1, store } = await makeD1Store("brand_slug");
    await store.insert(makeEntry(3));
    const row = d1.db.prepare("SELECT brand_slug FROM api_request_logs").all()[0] as { brand_slug: string };
    expect(row.brand_slug).toBe("brand-a");
  });

  it("gracefully skips writes and reads when the table is missing", async () => {
    const d1 = new ShimD1();
    const store = new D1RequestLogStore(d1);
    expect(await store.insert(makeEntry(1))).toEqual({ ok: false, skipped: "missing_table" });
    expect((await store.list()).data).toEqual([]);
    expect(await store.getByIdOrRequestId("req-00000001")).toBeNull();
    expect(await store.prune()).toEqual({ deleted_expired: 0, deleted_overflow: 0, remaining: 0 });
  });

  it("encodes cursors as base64url created_at|id", () => {
    const c = encodeRequestLogCursor("2026-12-20T00:00:00.000Z", "log_1");
    expect(c).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeRequestLogCursor(c)).toEqual({ created_at: "2026-12-20T00:00:00.000Z", id: "log_1" });
  });
});

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------

describe("createRequestLoggerMiddleware", () => {
  it("generates x-request-id, exposes it, sets context.data, and dual-writes via waitUntil", async () => {
    const memory = new MemoryRequestLogStore();
    let releaseInsert: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseInsert = resolve;
    });
    const store: RequestLogStore = {
      insert: async (e) => {
        await gate; // a slow hot store must never delay the response
        return memory.insert(e);
      },
      list: (q) => memory.list(q),
      getByIdOrRequestId: (id, o) => memory.getByIdOrRequestId(id, o),
      prune: (o) => memory.prune(o),
    };
    const sink = vi.fn(async () => ({ ok: true }));
    const mw = createRequestLoggerMiddleware({ store, sinks: [sink] });
    const ctx = makeContext(
      new Request("https://app.example.com/api/items/123?token=abc&page=2", {
        headers: { "user-agent": "vitest-agent", "access-control-request-method": "GET" },
      }),
      async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json", "Access-Control-Expose-Headers": "x-total" },
        }),
    );
    const res = await mw(ctx);
    const rid = res.headers.get("x-request-id")!;
    expect(rid).toMatch(/^[0-9a-f-]{36}$/);
    expect(ctx.data.requestId).toBe(rid);
    expect(res.headers.get("access-control-expose-headers")).toBe("x-total, x-request-id");
    expect(memory.size).toBe(0); // response returned while the write is still pending
    expect(ctx.pending).toHaveLength(1);
    releaseInsert();
    await Promise.all(ctx.pending);
    expect(sink).toHaveBeenCalledTimes(1);
    const [entry] = memory.snapshot();
    expect(entry).toMatchObject({
      request_id: rid,
      method: "GET",
      path: "/api/items/123",
      route: "/api/items/:id",
      status: 200,
      status_class: "2xx",
      error_code: null,
      source: "console",
      user_agent: "vitest-agent",
    });
    expect(entry!.detail).toEqual({ query_keys: ["token", "page"] });
    expect(JSON.stringify(entry)).not.toContain("abc");
  });

  it("reuses a safe inbound x-request-id and replaces an unsafe one", async () => {
    const mw = createRequestLoggerMiddleware({ store: new MemoryRequestLogStore() });
    const ok = await mw(
      makeContext(new Request("https://a.test/api/x", { headers: { "x-request-id": "client-req-12345" } }), async () => new Response("ok")),
    );
    expect(ok.headers.get("x-request-id")).toBe("client-req-12345");
    const bad = await mw(
      makeContext(new Request("https://a.test/api/x", { headers: { "x-request-id": "<script>alert(1)</script>" } }), async () => new Response("ok")),
    );
    expect(bad.headers.get("x-request-id")).not.toContain("<");
  });

  it("logs thrown errors as 500 internal_server_error and rethrows the original error", async () => {
    const store = new MemoryRequestLogStore();
    const mw = createRequestLoggerMiddleware({ store });
    const boom = new Error("db exploded for owner@example.com");
    const ctx = makeContext(new Request("https://a.test/api/boom", { method: "POST" }), async () => {
      throw boom;
    });
    await expect(mw(ctx)).rejects.toBe(boom);
    await Promise.all(ctx.pending);
    const [entry] = store.snapshot();
    expect(entry).toMatchObject({ status: 500, status_class: "5xx", error_code: "internal_server_error" });
    expect(entry!.fix_hint).toContain("x-request-id");
    expect(JSON.stringify(entry!.detail)).toContain("[email]");
    expect(JSON.stringify(entry!.detail)).not.toContain("owner@example.com");
  });

  it("extracts error_code + fix from >= 400 JSON bodies without consuming the response", async () => {
    const store = new MemoryRequestLogStore();
    const mw = createRequestLoggerMiddleware({ store });
    const ctx = makeContext(new Request("https://a.test/api/webhooks/inbound", { method: "POST" }), async () =>
      new Response(JSON.stringify({ error: "invalid_hmac_signature" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const res = await mw(ctx);
    expect(await res.json()).toEqual({ error: "invalid_hmac_signature" });
    await Promise.all(ctx.pending);
    const [entry] = store.snapshot();
    expect(entry).toMatchObject({
      status: 401,
      error_code: "invalid_hmac_signature",
      source: "webhook",
    });
    expect(entry!.fix_hint).toBe(resolveDefaultFixHint("invalid_hmac_signature"));
  });

  it("captures MCP JSON-RPC errors, tool names, operators, and tenants from context.data", async () => {
    const store = new MemoryRequestLogStore();
    const mw = createRequestLoggerMiddleware({ store });
    const data: Record<string, unknown> = {};
    const ctx = makeContext(
      new Request("https://a.test/api/mcp", { method: "POST", headers: { authorization: "Bearer shk_live_secretsecret" } }),
      async () => {
        data.mcpTool = "send_reply";
        data.operator = { type: "api_key", name: "Agent Bot", api_key_id: "key_1", tenant_scope: "brand-a" };
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: 7, error: { code: -32001, message: "scope", data: { error_code: "insufficient_api_key_scope" } } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
      data,
    );
    await mw(ctx);
    await Promise.all(ctx.pending);
    const [entry] = store.snapshot();
    expect(entry).toMatchObject({
      source: "mcp",
      status: 200,
      error_code: "insufficient_api_key_scope",
      mcp_tool: "send_reply",
      actor_type: "api_key",
      actor_name: "Agent Bot",
      api_key_id: "key_1",
      tenant_scope: "brand-a",
    });
    expect(entry!.fix_hint).toBeTruthy();
    expect(JSON.stringify(entry)).not.toContain("shk_live_secretsecret");
  });

  it("skips OPTIONS, honours shouldLog for < 400, and always logs >= 400", async () => {
    const store = new MemoryRequestLogStore();
    const mw = createRequestLoggerMiddleware({ store, shouldLog: () => false });
    const opt = makeContext(new Request("https://a.test/api/x", { method: "OPTIONS" }), async () => new Response(null, { status: 204 }));
    const optRes = await mw(opt);
    expect(optRes.headers.get("x-request-id")).toBeNull();
    expect(opt.pending).toHaveLength(0);

    const quiet = makeContext(new Request("https://a.test/api/health"), async () => new Response("ok"));
    const quietRes = await mw(quiet);
    expect(quietRes.headers.get("x-request-id")).toBeTruthy();
    expect(quiet.pending).toHaveLength(0);

    const loud = makeContext(new Request("https://a.test/api/health"), async () => new Response("nope", { status: 404 }));
    await mw(loud);
    await Promise.all(loud.pending);
    expect(store.snapshot()[0]).toMatchObject({ status: 404, error_code: "not_found" });
  });

  it("never blocks or throws when the store or sink fails, and copes with immutable headers", async () => {
    const onError = vi.fn();
    const failingStore: RequestLogStore = {
      insert: async () => {
        throw new Error("store down");
      },
      list: async () => {
        throw new Error("n/a");
      },
      getByIdOrRequestId: async () => null,
      prune: async () => ({ deleted_expired: 0, deleted_overflow: 0, remaining: 0 }),
    };
    const mw = createRequestLoggerMiddleware({
      store: () => failingStore,
      sinks: [() => Promise.reject(new Error("sink down"))],
      onError,
    });
    const immutable = Response.redirect("https://a.test/next", 302);
    const ctx = makeContext(new Request("https://a.test/api/go"), async () => immutable);
    const res = await mw(ctx);
    expect(res.status).toBe(302);
    expect(res.headers.get("x-request-id")).toBeTruthy();
    await Promise.all(ctx.pending);
    expect(onError).toHaveBeenCalledWith(expect.any(Error), "write");
    expect(onError).toHaveBeenCalledWith(expect.any(Error), "sink");
  });

  it("writes through the D1 store end-to-end with brand_slug tenant column", async () => {
    const { store } = await makeD1Store("brand_slug");
    const mw = createRequestLoggerMiddleware({
      store,
      resolveActor: () => ({ tenant_scope: "brand-a", actor_type: "operator", actor_name: "Ops" }),
    });
    const ctx = makeContext(new Request("https://a.test/api/conversations/42", { method: "PATCH" }), async () =>
      new Response(JSON.stringify({ error: "conversation_conflict" }), { status: 409, headers: { "Content-Type": "application/json" } }),
    );
    const res = await mw(ctx);
    await Promise.all(ctx.pending);
    const found = await store.getByIdOrRequestId(res.headers.get("x-request-id")!, { allowed_tenants: ["brand-a"] });
    expect(found).toMatchObject({ status: 409, error_code: "conversation_conflict", tenant_scope: "brand-a" });
    expect(await store.getByIdOrRequestId(res.headers.get("x-request-id")!, { allowed_tenants: ["brand-b"] })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// OTLP sink
// ---------------------------------------------------------------------------

describe("createHyperdxRequestLogSink", () => {
  it("posts an OTLP /v1/logs payload with resource + structured attributes and redirect: manual", async () => {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 200 }));
    const sink = createHyperdxRequestLogSink({
      endpoint: "https://otel.example.com/",
      ingestionKey: "ingest-key",
      serviceName: "demo-hub",
      serviceVersion: "1.2.3",
      environment: "preview",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const entry = makeEntry(3, { tenant_scope: "brand-a", mcp_tool: "list_logs" });
    expect(await sink(entry)).toEqual({ ok: true, status: 200 });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://otel.example.com/v1/logs");
    expect(init!.redirect).toBe("manual");
    expect((init!.headers as Record<string, string>).Authorization).toBe("ingest-key");
    const body = JSON.parse(String(init!.body));
    const resourceLog = body.resourceLogs[0];
    const resAttrs = Object.fromEntries(resourceLog.resource.attributes.map((a: any) => [a.key, a.value]));
    expect(resAttrs["service.name"]).toEqual({ stringValue: "demo-hub" });
    expect(resAttrs["service.version"]).toEqual({ stringValue: "1.2.3" });
    expect(resAttrs["deployment.environment"]).toEqual({ stringValue: "preview" });
    expect(resourceLog.scopeLogs[0].scope.name).toBe("demo-hub.request-logs");
    const rec = resourceLog.scopeLogs[0].logRecords[0];
    expect(rec.severityText).toBe("WARN");
    const attrs = Object.fromEntries(rec.attributes.map((a: any) => [a.key, a.value]));
    expect(attrs["http.request.method"]).toEqual({ stringValue: "POST" });
    expect(attrs["url.path"]).toEqual({ stringValue: "/api/items/3" });
    expect(attrs["http.route"]).toEqual({ stringValue: "/api/items/:id" });
    expect(attrs["http.response.status_code"]).toEqual({ intValue: 404 });
    expect(attrs["http.duration_ms"]).toEqual({ intValue: 13 });
    expect(attrs["request.id"]).toEqual({ stringValue: "req-00000003" });
    expect(attrs["error.code"]).toEqual({ stringValue: "not_found" });
    expect(attrs["log.source"]).toEqual({ stringValue: "api" });
    expect(attrs["api_key.id"]).toEqual({ stringValue: "key_odd" });
    expect(attrs["tenant.scope"]).toEqual({ stringValue: "brand-a" });
    expect(attrs["mcp.tool"]).toEqual({ stringValue: "list_logs" });
  });

  it("is non-throwing and skips when not configured", async () => {
    const unconfigured = createHyperdxRequestLogSink({ serviceName: "x", endpoint: "", ingestionKey: "" });
    expect(await unconfigured(makeEntry(1))).toEqual({ ok: false, skipped: "not_configured" });
    const failing = createHyperdxRequestLogSink({
      serviceName: "x",
      endpoint: "https://otel.example.com/v1/logs",
      ingestionKey: "k",
      fetchImpl: (async () => {
        throw new Error("network down");
      }) as unknown as typeof fetch,
    });
    expect(await failing(makeEntry(1))).toMatchObject({ ok: false, error: "network down" });
    const redirected = createHyperdxRequestLogSink({
      serviceName: "x",
      endpoint: "https://otel.example.com/v1/logs",
      ingestionKey: "k",
      fetchImpl: (async () => new Response(null, { status: 302 })) as unknown as typeof fetch,
    });
    expect(await redirected(makeEntry(1))).toEqual({ ok: false, status: 302 });
    expect(buildRequestLogOtlpPayload(makeEntry(5), { serviceName: "x" })).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// REST handlers + MCP tools
// ---------------------------------------------------------------------------

describe("createRequestLogsHandlers", () => {
  it("lists with filters, tenant scoping, trace_url, and 400 on malformed query", async () => {
    const store = new MemoryRequestLogStore({ now: () => BASE_TIME + 100 * 60_000 });
    await seed(store, 12);
    const handlers = createRequestLogsHandlers<{ request: Request; data: { tenants: string[] | null } }>({
      store,
      resolveAllowedTenants: (ctx) => ctx.data.tenants,
      traceExplorerBaseUrl: "https://trace.example.com/search",
    });
    const res = await handlers.handleList({
      request: new Request("https://a.test/api/logs?status_class=4xx&limit=50"),
      data: { tenants: ["brand-a"] },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.object).toBe("list");
    expect(body.data.every((e: any) => e.tenant_scope === "brand-a" && e.status_class === "4xx")).toBe(true);
    expect(body.data[0].trace_url).toContain("https://trace.example.com/search?");
    expect(decodeURIComponent(body.data[0].trace_url)).toContain(`request.id:"${body.data[0].request_id}"`);

    const bad = await handlers.handleList({ request: new Request("https://a.test/api/logs?cursor=@@@"), data: { tenants: null } });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: "invalid_query", field: "cursor" });
  });

  it("returns 404 for foreign, unscoped, or missing ids and 200 for visible ones", async () => {
    const store = new MemoryRequestLogStore();
    const all = await seed(store, 6);
    const handlers = createRequestLogsHandlers<{ request: Request; data: { tenants: string[] | null } }>({
      store,
      resolveAllowedTenants: (ctx) => ctx.data.tenants,
    });
    const scopedCtx = { request: new Request("https://a.test/api/logs/x"), data: { tenants: ["brand-a"] } };
    const own = all.find((e) => e.tenant_scope === "brand-a")!;
    const foreign = all.find((e) => e.tenant_scope === "brand-b")!;
    const unscoped = all.find((e) => e.tenant_scope === null)!;
    const okRes = await handlers.handleGetById(scopedCtx, own.request_id);
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toMatchObject({ object: "request_log", data: { id: own.id, trace_url: null } });
    expect((await handlers.handleGetById(scopedCtx, foreign.id)).status).toBe(404);
    expect((await handlers.handleGetById(scopedCtx, unscoped.id)).status).toBe(404);
    expect((await handlers.handleGetById(scopedCtx, "nope-nope")).status).toBe(404);
    const platformCtx = { request: scopedCtx.request, data: { tenants: null } };
    expect((await handlers.handleGetById(platformCtx, unscoped.id)).status).toBe(200);
    expect(handlers.buildTraceExplorerUrl(own, "https://t.example.com/x?rid={request_id}")).toBe(
      `https://t.example.com/x?rid=${own.request_id}`,
    );
  });
});

describe("createRequestLogsMcpTools", () => {
  it("exposes list_logs and get_log read tools with tenant scrubbing", async () => {
    const store = new MemoryRequestLogStore();
    const all = await seed(store, 9);
    const tools = createRequestLogsMcpTools({ store });
    expect(tools.definitions.map((d) => [d.name, d.scope])).toEqual([
      ["list_logs", "read"],
      ["get_log", "read"],
    ]);
    const listed = (await tools.call("list_logs", { status_class: "4xx", limit: 50 }, { allowed_tenants: ["brand-a"] })) as any;
    expect(listed.object).toBe("list");
    expect(listed.data.length).toBeGreaterThan(0);
    expect(listed.data.every((e: any) => e.tenant_scope === "brand-a")).toBe(true);
    const foreign = all.find((e) => e.tenant_scope === "brand-b")!;
    expect(await tools.call("get_log", { id: foreign.request_id }, { allowed_tenants: ["brand-a"] })).toMatchObject({
      error: "not_found",
    });
    expect(await tools.call("get_log", { id: foreign.request_id }, {})).toMatchObject({
      object: "request_log",
      data: { id: foreign.id },
    });
    expect(await tools.call("list_logs", { status_class: "9xx" }, {})).toMatchObject({ error: "invalid_query" });
    expect(await tools.call("drop_logs", {}, {})).toMatchObject({ error: "unknown_tool" });
  });
});

// ---------------------------------------------------------------------------
// HTML view
// ---------------------------------------------------------------------------

describe("renderRequestLogsViewHtml & caller dedupe", () => {
  it("normalizes and deduplicates caller labels across backend and renderer", () => {
    expect(formatRequestLogCaller({ api_key_name: "Ops bot", actor_name: "ops-bot", actor_type: "api_key" })).toBe(
      "Ops bot",
    );
    expect(formatRequestLogCaller({ api_key_name: null, actor_name: "service:service", actor_type: "service" })).toBe(
      "service",
    );
    expect(formatRequestLogCaller({ api_key_name: "CI Key", actor_name: "Alice", actor_type: "operator" })).toBe(
      "CI Key · Alice",
    );
    expect(formatRequestLogCaller({ api_key_name: null, actor_name: null, actor_type: "webhook" })).toBe("webhook");
    expect(formatRequestLogCaller({ api_key_name: null, actor_name: null, actor_type: null })).toBeNull();

    const resolved = defaultResolveRequestLogActor({
      request: new Request("https://a.test/api/x"),
      next: async () => new Response("ok"),
      data: {
        operator: { type: "service", name: "ops-bot", api_key_name: "Ops bot" },
      },
    });
    expect(resolved.api_key_name).toBe("Ops bot");
    expect(resolved.actor_name).toBeNull();

    const colonResolved = defaultResolveRequestLogActor({
      request: new Request("https://a.test/api/x"),
      next: async () => new Response("ok"),
      data: { operator: "service:service" },
    });
    expect(colonResolved.actor_name).toBe("service");
  });

  it("renders a minimalist, vendor-neutral in-app console with default-off external trace link", () => {
    const defZh = renderRequestLogsViewHtml({ apiBaseUrl: "/api/logs", nonce: "n0nce" });
    const withTraceEn = renderRequestLogsViewHtml({
      locale: "en",
      fragment: true,
      showExternalTraceLink: true,
    });
    for (const html of [defZh, withTraceEn]) {
      expect(html).not.toMatch(/hyperdx|clickhouse|cloudflare|sentry/i);
      expect(html).not.toMatch(/\bD1\b/);
      expect(html).toContain("<select name=\"lwin\"");
      expect(html).toContain("<select name=\"lsource\"");
      expect(html).toContain("data-rl-status-seg");
      expect(html).toContain('name="lstatus"');
      expect(html).toContain('name="lkey"');
      expect(html).toContain('name="lq"');
      expect(html).toContain("data-rl-reset");
      expect(html).toContain("data-copy-request-id");
      expect(html).toContain("data-copy-json");
      expect(html).toContain("data-filter-key");
      expect(html).toContain("data-rl-more");
      expect(html).toContain("popstate");
      expect(html).toContain("hydrateStateFromUrl()");
      expect(html).toContain("new IntersectionObserver(");
      expect(html).toContain('rootMargin:"480px 0px"');
      expect(html).toContain("dedupeCaller");
      expect(html).toContain("next_cursor");
      expect(html).not.toContain("Completed");
    }
    expect(defZh).toContain('"showExternalTrace":false');
    expect(defZh).toContain("<!doctype html>");
    expect(defZh).toContain("请求日志");
    expect(defZh).toContain('nonce="n0nce"');
    expect(withTraceEn).toContain('"showExternalTrace":true');
    expect(withTraceEn).not.toContain("<!doctype html>");
    expect(withTraceEn).toContain("Copy JSON");
    expect(withTraceEn).toContain("Fix");
    const escaped = renderRequestLogsViewHtml({ title: "<img src=x onerror=alert(1)>" });
    expect(escaped).not.toContain("<img src=x");
  });
});
