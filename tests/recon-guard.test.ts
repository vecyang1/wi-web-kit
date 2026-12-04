import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_HONEYPOT_PATHS,
  DEFAULT_RECON_WEIGHTS,
  KvReconRiskStore,
  MemoryReconRiskStore,
  UpstashRedisReconRiskStore,
  createApolloReconPlugin,
  createReconGuard,
  createReconGuardAdminHandlers,
  evaluateReconSignals,
  recordReconSignal,
  renderReconGuardObservabilityHtml,
  type CloudflareKvNamespaceLike,
} from "../src/recon-guard.js";

function createMockKv(): CloudflareKvNamespaceLike & { data: Map<string, string>; ttls: Map<string, number | undefined> } {
  const data = new Map<string, string>();
  const ttls = new Map<string, number | undefined>();
  return {
    data,
    ttls,
    async get(key: string, type?: "text" | "json") {
      const raw = data.get(key);
      if (raw === undefined) return null;
      return type === "json" ? JSON.parse(raw) : raw;
    },
    async put(key: string, value: string, options?: { expirationTtl?: number }) {
      data.set(key, value);
      ttls.set(key, options?.expirationTtl);
    },
    async delete(key: string) {
      data.delete(key);
      ttls.delete(key);
    },
  };
}

describe("wi-web-kit/recon-guard", () => {
  describe("evaluateReconSignals (zero-false-positive detectors)", () => {
    it("detects GraphQL introspection (__schema and __type) in body and query params", () => {
      const schemaBody = evaluateReconSignals({
        pathname: "/api/graphql",
        method: "POST",
        body: JSON.stringify({ query: "query { __schema { types { name } } }" }),
      });
      expect(schemaBody.matchedSignals.map((s) => s.kind)).toEqual(["graphql_introspection"]);
      expect(schemaBody.scoreDelta).toBe(DEFAULT_RECON_WEIGHTS.graphql_introspection);

      const typeQuery = evaluateReconSignals({
        pathname: "/graphql",
        method: "GET",
        query: "query=%7B__type(name%3A%22User%22)%7Bfields%7Bname%7D%7D%7D",
      });
      expect(typeQuery.matchedSignals.map((s) => s.kind)).toEqual(["graphql_introspection"]);
      expect(typeQuery.scoreDelta).toBe(100);
    });

    it("avoids false positives on normal REST payloads or GraphQL string literals mentioning __schema", () => {
      const restPost = evaluateReconSignals({
        pathname: "/api/posts",
        method: "POST",
        body: JSON.stringify({
          title: "How __schema works in GraphQL",
          content: "Never expose __type(name) in production.",
        }),
      });
      expect(restPost.matchedSignals).toEqual([]);
      expect(restPost.scoreDelta).toBe(0);

      const gqlStringLiteral = evaluateReconSignals({
        pathname: "/api/graphql",
        method: "POST",
        body: JSON.stringify({
          operationName: "CreateNote",
          query: 'mutation CreateNote { createNote(text: "Explain __schema and __type(User)") { id } }',
        }),
      });
      expect(gqlStringLiteral.matchedSignals).toEqual([]);
      expect(gqlStringLiteral.scoreDelta).toBe(0);
    });

    it("supports allowLocalhost bypass for GraphQL introspection and persisted-query allowlist", () => {
      const localIntrospection = evaluateReconSignals(
        {
          pathname: "/api/graphql",
          hostname: "localhost",
          body: JSON.stringify({ query: "{ __schema { queryType { name } } }" }),
        },
        { allowLocalhost: true },
      );
      expect(localIntrospection.matchedSignals).toEqual([]);

      const prodIntrospection = evaluateReconSignals(
        {
          pathname: "/api/graphql",
          hostname: "api.example.com",
          body: JSON.stringify({ query: "{ __schema { queryType { name } } }" }),
        },
        { allowLocalhost: true },
      );
      expect(prodIntrospection.matchedSignals.map((s) => s.kind)).toEqual(["graphql_introspection"]);

      const allowedOp = evaluateReconSignals(
        {
          pathname: "/api/graphql",
          hostname: "api.example.com",
          body: JSON.stringify({
            operationName: "GetViewerProfile",
            query: "query GetViewerProfile { viewer { id } }",
          }),
        },
        { allowedOperations: ["GetViewerProfile", "ListProjects"] },
      );
      expect(allowedOp.matchedSignals).toEqual([]);

      const unknownOp = evaluateReconSignals(
        {
          pathname: "/api/graphql",
          hostname: "api.example.com",
          body: JSON.stringify({
            operationName: "DumpAllUsers",
            query: "query DumpAllUsers { users { email } }",
          }),
        },
        { allowedOperations: ["GetViewerProfile", "ListProjects"] },
      );
      expect(unknownOp.matchedSignals.map((s) => s.kind)).toEqual(["unknown_graphql_operation"]);
      expect(unknownOp.scoreDelta).toBe(DEFAULT_RECON_WEIGHTS.unknown_graphql_operation);
    });

    it("detects default and custom honeypot routes cleanly", () => {
      for (const path of DEFAULT_HONEYPOT_PATHS) {
        const result = evaluateReconSignals({ pathname: path, method: "GET" });
        expect(result.matchedSignals.map((s) => s.kind)).toEqual(["honeypot_route"]);
        expect(result.scoreDelta).toBe(100);
      }

      const nested = evaluateReconSignals({ pathname: "/api/v1/debug/vars", method: "GET" });
      expect(nested.matchedSignals.map((s) => s.kind)).toEqual(["honeypot_route"]);

      const safePath = evaluateReconSignals({ pathname: "/api/v1/debugger-docs", method: "GET" });
      expect(safePath.matchedSignals).toEqual([]);
    });

    it("detects batched GraphQL introspection and blocks anonymous queries under allowedOperations", () => {
      const batched = evaluateReconSignals({
        pathname: "/api/graphql",
        method: "POST",
        body: JSON.stringify([
          { operationName: "Health", query: "query Health { ok }" },
          { query: "query { # sneaky\n __schema { types { name } } }" },
        ]),
      });
      expect(batched.matchedSignals.map((s) => s.kind)).toEqual(["graphql_introspection"]);

      const anon = evaluateReconSignals(
        {
          pathname: "/api/graphql",
          method: "POST",
          body: JSON.stringify({ query: "{ users { id } }" }),
        },
        { allowedOperations: ["Health"] },
      );
      expect(anon.matchedSignals.map((s) => s.kind)).toEqual(["unknown_graphql_operation"]);

      // Regression: unknown or prototype-property explicitSignals never produce NaN scoreDelta
      const unknownSignals = evaluateReconSignals({
        pathname: "/api/items",
        explicitSignals: ["bogus_signal" as never, "constructor" as never, "toString" as never],
      });
      expect(unknownSignals.matchedSignals).toEqual([]);
      expect(unknownSignals.scoreDelta).toBe(0);
      expect(Number.isNaN(unknownSignals.scoreDelta)).toBe(false);
    });
  });

  describe("createReconGuard (graduated circuit breaker)", () => {
    it("transitions cleanly from allow -> throttle (429 + onAlert once) -> suspend (403 + onSuspend)", async () => {
      const onAlert = vi.fn();
      const onSuspend = vi.fn();
      const guard = createReconGuard({
        appealUrl: "https://app.example.com/appeal",
        onAlert,
        onSuspend,
      });

      // First 404 probe: score 25 -> allow
      const d1 = await recordReconSignal(guard, "user_42", "unknown_api_404", {
        pathname: "/api/v1/ghost",
      });
      expect(d1.action).toBe("allow");
      expect(d1.score).toBe(25);
      expect(onAlert).not.toHaveBeenCalled();

      // Second enum probe: score 25 + 30 = 55 -> throttle (429), onAlert fires once
      const d2 = await recordReconSignal(guard, "user_42", "malformed_enum_probe", {
        pathname: "/api/v1/orders",
        detail: "status=ADMIN_BYPASS",
      });
      expect(d2.action).toBe("throttle");
      expect(d2.score).toBe(55);
      expect(onAlert).toHaveBeenCalledTimes(1);

      // Third 404 probe: score 55 + 25 = 80 -> still throttle, onAlert NOT fired again in same window
      const d3 = await recordReconSignal(guard, "user_42", "unknown_api_404", {
        pathname: "/api/v1/ghost2",
      });
      expect(d3.action).toBe("throttle");
      expect(d3.score).toBe(80);
      expect(onAlert).toHaveBeenCalledTimes(1);
      expect(onSuspend).not.toHaveBeenCalled();

      // Fourth 404 probe via guardRequest explicitSignals: score 80 + 25 = 105 -> suspend (403)
      const req = new Request("https://app.example.com/api/v1/ghost3", { method: "GET" });
      const res4 = await guard.guardRequest(req, {
        actorId: "user_42",
        explicitSignals: ["unknown_api_404"],
      });
      expect(res4.decision.action).toBe("suspend");
      expect(res4.decision.score).toBe(105);
      expect(res4.decision.incidentId).toMatch(/^inc_/);
      expect(onSuspend).toHaveBeenCalledTimes(1);
      expect(onSuspend.mock.calls[0]?.[0]).toMatchObject({
        actorId: "user_42",
        incidentId: res4.decision.incidentId,
      });

      expect(res4.response).toBeDefined();
      expect(res4.response?.status).toBe(403);
      expect(res4.response?.headers.get("cache-control")).toBe("no-store");
      const body4 = (await res4.response?.json()) as Record<string, unknown>;
      expect(body4).toMatchObject({
        ok: false,
        code: "ACCOUNT_TEMPORARILY_SUSPENDED",
        incidentId: res4.decision.incidentId,
        appealUrl: "https://app.example.com/appeal",
      });
      expect(typeof body4.message).toBe("string");
      expect((body4.message as string).length).toBeGreaterThan(10);

      // Subsequent benign request from suspended actor stays blocked with same incidentId
      const benignReq = new Request("https://app.example.com/api/profile", { method: "GET" });
      const res5 = await guard.guardRequest(benignReq, { actorId: "user_42" });
      expect(res5.decision.action).toBe("suspend");
      expect(res5.decision.alreadySuspended).toBe(true);
      expect(res5.decision.incidentId).toBe(res4.decision.incidentId);
      expect(res5.response?.status).toBe(403);
      expect(onSuspend).toHaveBeenCalledTimes(1);
    });

    it("returns 429 with Retry-After on throttle via guardRequest", async () => {
      const guard = createReconGuard({
        allowedOperations: ["GetMe"],
      });

      const req = new Request("https://app.example.com/api/graphql", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operationName: "SneakyQuery",
          query: "query SneakyQuery { secret }",
        }),
      });
      const result = await guard.guardRequest(req, { actorId: "user_99" });
      expect(result.decision.action).toBe("throttle");
      expect(result.decision.score).toBe(60);
      expect(result.response?.status).toBe(429);
      expect(Number(result.response?.headers.get("retry-after"))).toBeGreaterThan(0);
      const json = (await result.response?.json()) as Record<string, unknown>;
      expect(json.code).toBe("RECON_RATE_LIMITED");
      // Verify original request body was not consumed
      expect(await req.text()).toContain("SneakyQuery");
    });

    it("supports monitor shadow mode without blocking or calling onSuspend", async () => {
      const onAlert = vi.fn();
      const onSuspend = vi.fn();
      const guard = createReconGuard({
        mode: "monitor",
        onAlert,
        onSuspend,
      });

      const req = new Request("https://app.example.com/.env", { method: "GET" });
      const result = await guard.guardRequest(req, { actorId: "shadow_actor" });

      expect(result.decision.mode).toBe("monitor");
      expect(result.decision.action).toBe("allow");
      expect(result.decision.wouldAction).toBe("suspend");
      expect(result.decision.enforced).toBe(false);
      expect(result.decision.score).toBe(100);
      expect(result.response).toBeUndefined();
      expect(onSuspend).not.toHaveBeenCalled();
      expect(onAlert).toHaveBeenCalledTimes(1);

      const status = await guard.getStatus();
      expect(status.suspendedActors).toEqual([]);
      expect(status.topRiskActors[0]?.actorId).toBe("shadow_actor");
      expect(status.recentEvents.length).toBeGreaterThan(0);
    });

    it("immediately suspends on cross_tenant_idor and supports localhost introspection bypass", async () => {
      const guard = createReconGuard({ allowLocalhost: true });

      const localReq = new Request("http://127.0.0.1:8788/api/graphql", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: "{ __schema { types { name } } }" }),
      });
      const localRes = await guard.guardRequest(localReq, { actorId: "dev_user" });
      expect(localRes.decision.action).toBe("allow");
      expect(localRes.decision.score).toBe(0);
      expect(localRes.response).toBeUndefined();

      const idor = await recordReconSignal(guard, "tenant_attacker", "cross_tenant_idor", {
        pathname: "/api/orgs/other-org/invoices",
      });
      expect(idor.action).toBe("suspend");
      expect(idor.score).toBe(100);
    });

    it("fails closed with 403 even if onAlert or onSuspend hooks throw", async () => {
      const hookErrors: string[] = [];
      const guard = createReconGuard({
        onAlert: () => {
          throw new Error("slack webhook down");
        },
        onSuspend: () => {
          throw new Error("db timeout");
        },
        onHookError: (hook) => {
          hookErrors.push(hook);
        },
      });

      const res = await guard.guardRequest(
        new Request("https://app.example.com/.env", { method: "GET" }),
        { actorId: "hook_fail_actor" },
      );
      expect(res.decision.action).toBe("suspend");
      expect(res.response?.status).toBe(403);
      expect(hookErrors).toEqual(["onAlert", "onSuspend"]);
    });

    it("preserves existing suspension state under monitor mode and re-enforces when switched back", async () => {
      const onSuspend = vi.fn();
      const guard = createReconGuard({ onSuspend });

      // 1. Suspend actor in enforce mode
      const suspended = await recordReconSignal(guard, "persisted_bad_actor", "honeypot_route", {
        pathname: "/.env",
      });
      expect(suspended.action).toBe("suspend");
      const originalIncidentId = suspended.incidentId;
      expect(originalIncidentId).toBeTruthy();
      const beforeMonitor = await guard.getActor("persisted_bad_actor");
      expect(beforeMonitor?.suspended).toBe(true);
      expect(onSuspend).toHaveBeenCalledTimes(1);

      // 2. Switch to monitor mode and trigger another signal -> must NOT wipe suspension
      await guard.updateConfig({ mode: "monitor" });
      const monitorProbe = await recordReconSignal(guard, "persisted_bad_actor", "unknown_api_404", {
        pathname: "/api/ghost",
      });
      expect(monitorProbe.action).toBe("allow");
      expect(monitorProbe.wouldAction).toBe("suspend");
      expect(monitorProbe.incidentId).toBe(originalIncidentId);

      const duringMonitor = await guard.getActor("persisted_bad_actor");
      expect(duringMonitor?.suspended).toBe(true);
      expect(duringMonitor?.incidentId).toBe(originalIncidentId);
      expect(duringMonitor?.suspendedAtMs).toBe(beforeMonitor?.suspendedAtMs);
      expect(duringMonitor?.suspendReason).toBe(beforeMonitor?.suspendReason);

      // 3. Switch back to enforce mode -> benign request is still blocked with original incidentId
      await guard.updateConfig({ mode: "enforce" });
      const blockedAgain = await guard.guardRequest(
        new Request("https://app.example.com/api/profile", { method: "GET" }),
        { actorId: "persisted_bad_actor" },
      );
      expect(blockedAgain.decision.action).toBe("suspend");
      expect(blockedAgain.decision.alreadySuspended).toBe(true);
      expect(blockedAgain.decision.incidentId).toBe(originalIncidentId);
      expect(blockedAgain.response?.status).toBe(403);
      expect(onSuspend).toHaveBeenCalledTimes(1);
    });

    it("merges cross-instance runtime config updates and avoids drift when store write fails", async () => {
      const kv = createMockKv();
      const store = new KvReconRiskStore(kv, { prefix: "multi_worker:" });
      const workerA = createReconGuard({ store });
      const workerB = createReconGuard({ store });

      await workerA.updateConfig({ mode: "monitor" });
      const afterB = await workerB.updateConfig({ throttleThreshold: 40 });
      expect(afterB.mode).toBe("monitor");
      expect(afterB.throttleThreshold).toBe(40);
      expect((await workerA.getConfig()).throttleThreshold).toBe(40);

      // Simulate store write failure: localPatch must NOT drift
      const failingStore = new MemoryReconRiskStore();
      failingStore.setRuntimeConfig = async () => {
        throw new Error("KV write failed");
      };
      const isolatedGuard = createReconGuard({ store: failingStore, mode: "enforce" });
      await expect(isolatedGuard.updateConfig({ mode: "monitor" })).rejects.toThrow("KV write failed");
      expect((await isolatedGuard.getConfig()).mode).toBe("enforce");
    });
  });

  describe("Risk Store Adapters (Memory, Cloudflare KV, Upstash Redis)", () => {
    it("expires sliding-window risk scores in MemoryReconRiskStore", async () => {
      let currentMs = 1_700_000_000_000;
      const now = () => currentMs;
      const store = new MemoryReconRiskStore({ now });
      const guard = createReconGuard({ store, windowSec: 600, now });

      const d1 = await recordReconSignal(guard, "ephemeral_user", "malformed_enum_probe");
      expect(d1.score).toBe(30);

      // Advance 5 minutes (still inside 600s window)
      currentMs += 300_000;
      const d2 = await recordReconSignal(guard, "ephemeral_user", "malformed_enum_probe");
      expect(d2.score).toBe(60);
      expect(d2.action).toBe("throttle");

      // Advance past TTL (601s after last write)
      currentMs += 601_000;
      expect(await store.getActor("ephemeral_user")).toBeNull();
      const d3 = await recordReconSignal(guard, "ephemeral_user", "unknown_api_404");
      expect(d3.score).toBe(25);
      expect(d3.action).toBe("allow");
    });

    it("persists actors, audit events, and runtime config in KvReconRiskStore", async () => {
      const kv = createMockKv();
      const store = new KvReconRiskStore(kv, { prefix: "test_rg:" });
      const guard = createReconGuard({ store, windowSec: 300 });

      const decision = await recordReconSignal(guard, "kv_actor", "honeypot_route", {
        pathname: "/wp-login.php",
      });
      expect(decision.action).toBe("suspend");
      expect(kv.data.has("test_rg:actor:kv_actor")).toBe(true);
      expect(kv.ttls.get("test_rg:actor:kv_actor")).toBeGreaterThanOrEqual(60);

      const status = await guard.getStatus();
      expect(status.suspendedActors.map((a) => a.actorId)).toEqual(["kv_actor"]);
      expect(status.recentEvents.length).toBeGreaterThan(0);

      await guard.updateConfig({ mode: "monitor", throttleThreshold: 40 });
      const reloadedGuard = createReconGuard({ store });
      const reloadedConfig = await reloadedGuard.getConfig();
      expect(reloadedConfig.mode).toBe("monitor");
      expect(reloadedConfig.throttleThreshold).toBe(40);

      await guard.unsuspend("kv_actor", { reason: "verified false positive" });
      expect(await store.getActor("kv_actor")).toBeNull();
    });

    it("sends Upstash REST pipeline commands with zero SDK dependencies", async () => {
      const calls: Array<{ url: string; auth: string | null; commands: unknown[][] }> = [];
      const redisData = new Map<string, string>();
      const zsets = new Map<string, Map<string, number>>();
      const lists = new Map<string, string[]>();

      const mockFetch: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const headers = new Headers(init?.headers);
        const commands = JSON.parse(String(init?.body ?? "[]")) as unknown[][];
        calls.push({ url, auth: headers.get("authorization"), commands });

        const results = commands.map((cmd) => {
          const op = String(cmd[0]).toUpperCase();
          if (op === "GET") {
            return { result: redisData.get(String(cmd[1])) ?? null };
          }
          if (op === "SET") {
            redisData.set(String(cmd[1]), String(cmd[2]));
            return { result: "OK" };
          }
          if (op === "DEL") {
            redisData.delete(String(cmd[1]));
            return { result: 1 };
          }
          if (op === "ZADD") {
            const key = String(cmd[1]);
            const score = Number(cmd[2]);
            const member = String(cmd[3]);
            const map = zsets.get(key) ?? new Map<string, number>();
            map.set(member, score);
            zsets.set(key, map);
            return { result: 1 };
          }
          if (op === "ZREM") {
            const map = zsets.get(String(cmd[1]));
            map?.delete(String(cmd[2]));
            return { result: 1 };
          }
          if (op === "ZREVRANGE") {
            const map = zsets.get(String(cmd[1])) ?? new Map<string, number>();
            const sorted = [...map.entries()].sort((a, b) => b[1] - a[1]).map(([m]) => m);
            return { result: sorted.slice(Number(cmd[2]), Number(cmd[3]) + 1) };
          }
          if (op === "MGET") {
            return { result: cmd.slice(1).map((k) => redisData.get(String(k)) ?? null) };
          }
          if (op === "LPUSH") {
            const key = String(cmd[1]);
            const list = lists.get(key) ?? [];
            list.unshift(String(cmd[2]));
            lists.set(key, list);
            return { result: list.length };
          }
          if (op === "LTRIM") {
            const key = String(cmd[1]);
            const list = lists.get(key) ?? [];
            lists.set(key, list.slice(Number(cmd[2]), Number(cmd[3]) + 1));
            return { result: "OK" };
          }
          if (op === "LRANGE") {
            const list = lists.get(String(cmd[1])) ?? [];
            return { result: list.slice(Number(cmd[2]), Number(cmd[3]) + 1) };
          }
          return { result: null };
        });

        return new Response(JSON.stringify(results), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      };

      const store = new UpstashRedisReconRiskStore({
        url: "https://example.upstash.io",
        token: "upstash_test_token",
        fetchImpl: mockFetch,
      });
      const guard = createReconGuard({ store });

      const decision = await recordReconSignal(guard, "redis_actor", "graphql_introspection");
      expect(decision.action).toBe("suspend");
      expect(calls.length).toBeGreaterThan(0);
      expect(calls[0]?.url).toBe("https://example.upstash.io/pipeline");
      expect(calls[0]?.auth).toBe("Bearer upstash_test_token");

      const status = await guard.getStatus();
      expect(status.suspendedActors.map((a) => a.actorId)).toEqual(["redis_actor"]);
      expect(status.recentEvents.length).toBeGreaterThan(0);

      await guard.unsuspend("redis_actor", { reason: "cleared" });
      expect(await store.getActor("redis_actor")).toBeNull();
    });
  });

  describe("createApolloReconPlugin", () => {
    it("suspends actor on INTROSPECTION_DISABLED and scores BAD_USER_INPUT", async () => {
      const onSuspend = vi.fn();
      const guard = createReconGuard({ onSuspend });
      const plugin = createApolloReconPlugin(guard);

      // BAD_USER_INPUT adds 30 (malformed_enum_probe) -> allow on first hit
      const badInputCtx = {
        contextValue: { userId: "gql_user_1" },
        errors: [{ message: "Enum value INVALID_ROLE not found", extensions: { code: "BAD_USER_INPUT" } }],
        response: { http: { status: 200 } },
      };
      const hooks1 = await plugin.requestDidStart(badInputCtx);
      await hooks1.didEncounterErrors?.(badInputCtx);
      expect(onSuspend).not.toHaveBeenCalled();

      const actorAfterBadInput = await guard.getActor("gql_user_1");
      expect(actorAfterBadInput?.score).toBe(30);
      expect(actorAfterBadInput?.suspended).toBe(false);

      // INTROSPECTION_DISABLED adds 100 -> immediate suspend + HTTP 403
      const introCtx = {
        contextValue: { userId: "gql_user_2" },
        errors: [
          {
            message: "GraphQL introspection is not allowed by Apollo Server",
            extensions: { code: "INTROSPECTION_DISABLED" },
          },
        ],
        response: { http: { status: 400 } },
      };
      const hooks2 = await plugin.requestDidStart(introCtx);
      await hooks2.didEncounterErrors?.(introCtx);

      expect(onSuspend).toHaveBeenCalledTimes(1);
      expect(onSuspend.mock.calls[0]?.[0]).toMatchObject({ actorId: "gql_user_2" });
      expect(introCtx.response.http.status).toBe(403);
      const actorAfterIntro = await guard.getActor("gql_user_2");
      expect(actorAfterIntro?.suspended).toBe(true);
    });
  });

  describe("Admin Observability Endpoints & HTML Panel", () => {
    it("enforces authorizeAdmin fail-closed and serves status, simulate, unsuspend, and config endpoints", async () => {
      const onUnsuspend = vi.fn();
      const guard = createReconGuard();
      await recordReconSignal(guard, "bad_actor_7", "honeypot_route", {
        pathname: "/api/internal/schema",
      });

      const handlers = createReconGuardAdminHandlers({
        guard,
        authorizeAdmin: (req) =>
          req.headers.get("x-admin-token") === "secret-admin-key"
            ? { ok: true, adminId: "ops_vec" }
            : false,
        onUnsuspend,
      });

      // Unauthorized request fails closed
      const unauthRes = await handlers.handle(
        new Request("https://app.example.com/api/admin/recon-guard?view=status"),
      );
      expect(unauthRes.status).toBe(403);

      const authHeaders = {
        "x-admin-token": "secret-admin-key",
        "content-type": "application/json",
      };

      // 1. GET ?view=status (and /status path)
      const statusRes = await handlers.GET(
        new Request("https://app.example.com/api/admin/recon-guard/status", {
          headers: authHeaders,
        }),
      );
      expect(statusRes.status).toBe(200);
      const statusJson = (await statusRes.json()) as Record<string, unknown>;
      expect(statusJson.ok).toBe(true);
      expect((statusJson.suspendedActors as Array<{ actorId: string }>).map((a) => a.actorId)).toEqual([
        "bad_actor_7",
      ]);
      expect(JSON.stringify(statusJson)).not.toContain("secret-admin-key");

      // 2. POST ?action=simulate (dry-run without mutating state)
      const simRes = await handlers.POST(
        new Request("https://app.example.com/api/admin/recon-guard?action=simulate", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            pathname: "/api/graphql",
            method: "POST",
            body: JSON.stringify({ query: "{ __schema { types { name } } }" }),
          }),
        }),
      );
      expect(simRes.status).toBe(200);
      const simJson = (await simRes.json()) as Record<string, unknown>;
      expect(simJson).toMatchObject({
        ok: true,
        dryRun: true,
        scoreDelta: 100,
        verdict: "suspend",
      });
      // Confirm simulate did not mutate suspended actors
      expect((await guard.getStatus()).suspendedActors).toHaveLength(1);

      // Unrecognized explicitSignals in simulate returns 400 instead of NaN
      const badSimRes = await handlers.POST(
        new Request("https://app.example.com/api/admin/recon-guard?action=simulate", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            pathname: "/api/items",
            explicitSignals: ["not_a_known_signal"],
          }),
        }),
      );
      expect(badSimRes.status).toBe(400);

      // 3. POST ?action=config (live runtime tuning with read-after-write verification)
      const cfgRes = await handlers.POST(
        new Request("https://app.example.com/api/admin/recon-guard?action=config", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            mode: "monitor",
            throttleThreshold: 40,
            suspendThreshold: 90,
            honeypotPaths: ["/api/internal/schema", "/api/custom-trap"],
          }),
        }),
      );
      expect(cfgRes.status).toBe(200);
      const cfgJson = (await cfgRes.json()) as { ok: boolean; config: Record<string, unknown> };
      expect(cfgJson.ok).toBe(true);
      expect(cfgJson.config).toMatchObject({
        mode: "monitor",
        throttleThreshold: 40,
        suspendThreshold: 90,
        honeypotPaths: ["/api/internal/schema", "/api/custom-trap"],
      });

      // Invalid threshold config returns 400
      const badCfgRes = await handlers.POST(
        new Request("https://app.example.com/api/admin/recon-guard?action=config", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ throttleThreshold: 120, suspendThreshold: 80 }),
        }),
      );
      expect(badCfgRes.status).toBe(400);

      // Invalid honeypot path without leading slash returns 400
      const badTrapRes = await handlers.POST(
        new Request("https://app.example.com/api/admin/recon-guard?action=config", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ honeypotPaths: ["not-a-path"] }),
        }),
      );
      expect(badTrapRes.status).toBe(400);

      // Cloudflare Pages Functions onRequest adapter + HTML UI view
      const uiRes = await handlers.onRequest({
        request: new Request("https://app.example.com/api/admin/recon-guard?view=ui", {
          headers: authHeaders,
        }),
      });
      expect(uiRes.status).toBe(200);
      expect(uiRes.headers.get("content-type")).toContain("text/html");
      expect(await uiRes.text()).toContain("<!doctype html>");

      // 4. POST ?action=unsuspend (1-click unblock + onUnsuspend callback)
      const unsubRes = await handlers.POST(
        new Request("https://app.example.com/api/admin/recon-guard?action=unsuspend", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ actorId: "bad_actor_7", reason: "verified customer QA" }),
        }),
      );
      expect(unsubRes.status).toBe(200);
      const unsubJson = (await unsubRes.json()) as Record<string, unknown>;
      expect(unsubJson).toMatchObject({
        ok: true,
        actorId: "bad_actor_7",
        cleared: true,
      });
      expect(onUnsuspend).toHaveBeenCalledTimes(1);
      expect(onUnsuspend.mock.calls[0]?.[0]).toMatchObject({
        actorId: "bad_actor_7",
        reason: "verified customer QA",
        adminId: "ops_vec",
      });
      expect((await guard.getStatus()).suspendedActors).toEqual([]);
    });

    it("renders self-contained zero-CDN Read / Try / Tune observability HTML panel safely", () => {
      const html = renderReconGuardObservabilityHtml({
        apiBaseUrl: "/api/admin/recon-guard</script><script>alert(1)</script>",
        title: "Recon Guard <Ops> & Console",
        nonce: "nonce_abc123",
      });
      expect(html).toContain("<!doctype html>");
      expect(html).toContain("Recon Guard &lt;Ops&gt; &amp; Console");
      expect(html).toContain('nonce="nonce_abc123"');
      expect(html).not.toContain("<script src=");
      expect(html).not.toContain("https://cdn");
      expect(html).not.toContain("</script><script>alert(1)");
      expect(html).toContain("?view=status");
      expect(html).toContain("?action=simulate");
      expect(html).toContain("?action=unsuspend");
      expect(html).toContain("?action=config");
    });
  });
});
