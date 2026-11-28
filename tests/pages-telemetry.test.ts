import { describe, expect, it, vi } from "vitest";
import { createHyperdxTelemetryHandler } from "../src/pages-telemetry.js";

function makeRequest(body: unknown, rawText?: string): Request {
  return new Request("https://app.example.com/api/telemetry", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: rawText ?? JSON.stringify(body),
  });
}

describe("wi-web-kit/pages-telemetry", () => {
  it("returns 202 forwarded:false when ingest key or endpoint is missing", async () => {
    const handler = createHyperdxTelemetryHandler({
      defaultServiceName: "demo-site",
      defaultEndpoint: "https://logs.example.com/v1/logs",
    });

    const noKeyRes = await handler({ request: makeRequest({ action: "page_view" }), env: {} });
    expect(noKeyRes.status).toBe(202);
    expect(await noKeyRes.json()).toEqual({ ok: true, forwarded: false });

    const noEndpointHandler = createHyperdxTelemetryHandler({ defaultServiceName: "demo-site" });
    const noEndpointRes = await noEndpointHandler({
      request: makeRequest({ action: "page_view" }),
      env: { HYPERDX_INGEST_KEY: "test-key" },
    });
    expect(noEndpointRes.status).toBe(202);
    expect(await noEndpointRes.json()).toMatchObject({ ok: true, forwarded: false });
  });

  it("rejects invalid JSON, oversized payloads, and disallowed actions", async () => {
    const handler = createHyperdxTelemetryHandler({
      defaultServiceName: "demo-site",
      defaultEndpoint: "https://logs.example.com/v1/logs",
      allowedActions: ["probe_executed", "handled_error"],
      maxBodyBytes: 128,
    });
    const env = { HYPERDX_INGEST_KEY: "test-key" };

    const badJson = await handler({ request: makeRequest(null, "{broken"), env });
    expect(badJson.status).toBe(400);

    const tooLarge = await handler({
      request: makeRequest({ action: "probe_executed", pad: "x".repeat(200) }),
      env,
    });
    expect(tooLarge.status).toBe(413);

    const badAction = await handler({
      request: makeRequest({ action: "unknown_action" }),
      env,
    });
    expect(badAction.status).toBe(400);
    expect(await badAction.json()).toEqual({ ok: false, error: "unsupported_action" });
  });

  it("forwards sanitized OTLP payload and strips binary/secret fields", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      return new Response("", { status: 200 });
    });

    const handler = createHyperdxTelemetryHandler({
      defaultServiceName: "demo-site",
      defaultEndpoint: "https://logs.example.com/v1/logs",
      serviceVersion: "0.2.0",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const res = await handler({
      request: makeRequest({
        action: "handled_error",
        attributes: {
          code: 502,
          ratio: 0.75,
          retried: true,
          stage: "restore",
          token: "secret-should-drop",
          photo: "data:image/jpeg;base64,/9j/4AAQ",
          raw: "data:image/png;base64,AAAA",
        },
      }),
      env: { HYPERDX_INGEST_KEY: "ingest-key-xyz" },
    });

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: true, forwarded: true, status: 200 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://logs.example.com/v1/logs");

    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("ingest-key-xyz");
    expect(headers["User-Agent"]).toBe("demo-site/0.2.0");

    const otlp = JSON.parse(String(calls[0].init.body));
    const logRecord = otlp.resourceLogs[0].scopeLogs[0].logRecords[0];
    expect(logRecord.severityText).toBe("ERROR");
    expect(logRecord.body).toEqual({ stringValue: "handled_error" });
    const keys = logRecord.attributes.map((a: { key: string }) => a.key);
    expect(keys).toEqual(["action", "code", "ratio", "retried", "stage"]);
  });

  it("degrades gracefully with 202 when upstream fetch rejects", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("network down");
    });
    const handler = createHyperdxTelemetryHandler({
      defaultServiceName: "demo-site",
      defaultEndpoint: "https://logs.example.com/v1/logs",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const res = await handler({
      request: makeRequest({ action: "probe_executed" }),
      env: { HYPERDX_INGEST_KEY: "ingest-key-xyz" },
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ ok: false, forwarded: false });
  });
});
