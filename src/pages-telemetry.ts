export interface HyperdxPagesEnv {
  HYPERDX_INGEST_KEY?: string;
  HYPERDX_API_KEY?: string;
  HYPERDX_OTLP_URL?: string;
  HYPERDX_INGEST_URL?: string;
  SERVICE_NAME?: string;
  SERVICE_VERSION?: string;
}

export interface HyperdxPagesContext {
  request: Request;
  env: HyperdxPagesEnv;
}

export interface HyperdxTelemetryHandlerOptions {
  defaultServiceName: string;
  defaultEndpoint?: string;
  serviceVersion?: string;
  allowedActions?: Iterable<string>;
  errorActions?: Iterable<string>;
  maxAttributes?: number;
  maxStringLength?: number;
  maxBodyBytes?: number;
  fetchImpl?: typeof fetch;
}

interface TelemetryRequestBody {
  action?: unknown;
  attributes?: unknown;
}

interface OtlpAttribute {
  key: string;
  value: { stringValue: string } | { intValue: number } | { doubleValue: number } | { boolValue: boolean };
}

const ACTION_RE = /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/;
const ATTR_KEY_RE = /^[a-zA-Z0-9_.-]{1,32}$/;
const BLOCKED_KEY_RE =
  /(token|secret|password|passwd|authorization|cookie|api[_-]?key|credential|image|photo|blob|base64|binary|buffer|bytes|file[_-]?data|data[_-]?url)/i;
const BINARY_VAL_RE = /^(data:|blob:)/i;
const LONG_BASE64_RE = /^[A-Za-z0-9+/]{120,}={0,2}$/;

function jsonResponse(payload: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function createHyperdxTelemetryHandler(
  options: HyperdxTelemetryHandlerOptions,
): (context: HyperdxPagesContext) => Promise<Response> {
  const defaultService = options.defaultServiceName.trim() || "web-app";
  const defaultVersion = (options.serviceVersion ?? "0.1.0").trim() || "0.1.0";
  const defaultEndpoint = (options.defaultEndpoint ?? "").trim();
  const allowedSet = options.allowedActions ? new Set(options.allowedActions) : null;
  const errorSet = new Set(options.errorActions ?? ["handled_error"]);
  const maxAttributes = options.maxAttributes ?? 12;
  const maxStringLength = options.maxStringLength ?? 64;
  const maxBodyBytes = options.maxBodyBytes ?? 8192;

  return async (context: HyperdxPagesContext): Promise<Response> => {
    const env = context.env ?? {};
    const ingestKey = env.HYPERDX_INGEST_KEY?.trim() || env.HYPERDX_API_KEY?.trim() || "";
    if (!ingestKey) {
      return jsonResponse({ ok: true, forwarded: false }, 202);
    }

    const endpoint =
      env.HYPERDX_OTLP_URL?.trim() || env.HYPERDX_INGEST_URL?.trim() || defaultEndpoint;
    if (!endpoint) {
      return jsonResponse({ ok: true, forwarded: false, reason: "missing_endpoint" }, 202);
    }

    let rawText: string;
    try {
      rawText = await context.request.text();
    } catch {
      return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    }
    if (rawText.length > maxBodyBytes) {
      return jsonResponse({ ok: false, error: "payload_too_large" }, 413);
    }

    let body: TelemetryRequestBody;
    try {
      body = JSON.parse(rawText) as TelemetryRequestBody;
    } catch {
      return jsonResponse({ ok: false, error: "invalid_json" }, 400);
    }

    const action = typeof body?.action === "string" ? body.action.trim().slice(0, 64) : "";
    const validAction = allowedSet ? allowedSet.has(action) : ACTION_RE.test(action);
    if (!action || !validAction) {
      return jsonResponse({ ok: false, error: "unsupported_action" }, 400);
    }

    const attrList: OtlpAttribute[] = [{ key: "action", value: { stringValue: action } }];
    if (body.attributes && typeof body.attributes === "object" && !Array.isArray(body.attributes)) {
      let added = 0;
      for (const [k, v] of Object.entries(body.attributes as Record<string, unknown>)) {
        if (added >= maxAttributes) break;
        if (!ATTR_KEY_RE.test(k) || BLOCKED_KEY_RE.test(k)) continue;
        if (typeof v === "number" && Number.isFinite(v)) {
          attrList.push({
            key: k,
            value: Number.isInteger(v) ? { intValue: v } : { doubleValue: v },
          });
          added += 1;
        } else if (typeof v === "boolean") {
          attrList.push({ key: k, value: { boolValue: v } });
          added += 1;
        } else if (typeof v === "string") {
          const trimmed = v.trim();
          if (BINARY_VAL_RE.test(trimmed) || LONG_BASE64_RE.test(trimmed)) continue;
          attrList.push({ key: k, value: { stringValue: trimmed.slice(0, maxStringLength) } });
          added += 1;
        }
      }
    }

    const serviceName = env.SERVICE_NAME?.trim() || defaultService;
    const serviceVersion = env.SERVICE_VERSION?.trim() || defaultVersion;
    const isError = errorSet.has(action);
    const nowNano = `${Date.now()}000000`;

    const otlpBody = JSON.stringify({
      resourceLogs: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: serviceName } },
              { key: "service.version", value: { stringValue: serviceVersion } },
            ],
          },
          scopeLogs: [
            {
              scope: { name: `${serviceName}.edge-telemetry`, version: serviceVersion },
              logRecords: [
                {
                  timeUnixNano: nowNano,
                  observedTimeUnixNano: nowNano,
                  severityNumber: isError ? 17 : 9,
                  severityText: isError ? "ERROR" : "INFO",
                  body: { stringValue: action },
                  attributes: attrList,
                },
              ],
            },
          ],
        },
      ],
    });

    const f = options.fetchImpl ?? fetch;
    try {
      const res = await f(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: ingestKey,
          "User-Agent": `${serviceName}/${serviceVersion}`,
        },
        body: otlpBody,
      });
      return jsonResponse({ ok: res.ok, forwarded: true, status: res.status }, 202);
    } catch {
      return jsonResponse({ ok: false, forwarded: false }, 202);
    }
  };
}
