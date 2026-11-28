import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

export interface DiagnosticsModelRow { label: string; kind: string; model: string; reasoningEffort?: string; }
export interface DiagnosticsConfigField { key: string; label: string; type?: "text" | "number" | "boolean" | "select"; min?: number; max?: number; step?: number; options?: Array<{ value: string; label: string }>; }
export interface DiagnosticsProbeEntry { kind: string; model: string; ok: boolean; latencyMs?: number; error?: string; }
export interface DiagnosticsProbeSummary { healthOk: boolean; version?: string; healthLatencyMs: number; probes: DiagnosticsProbeEntry[]; }

export interface DiagnosticsSheetProps {
  open: boolean;
  onClose: () => void;
  apiBaseUrl: string;
  theme?: "light" | "dark";
  title?: string;
  models?: DiagnosticsModelRow[];
  configFields?: DiagnosticsConfigField[];
  adminToken?: string;
  onAdminTokenChange?: (token: string) => void;
  onProbeComplete?: (summary: DiagnosticsProbeSummary) => void;
  onConfigSaved?: (verifiedConfig: Record<string, unknown>) => void;
  onTrackAction?: (action: string, attrs?: Record<string, string | number | boolean>) => void;
  fetchImpl?: typeof fetch;
  children?: ReactNode;
}

const DEFAULT_FIELDS: DiagnosticsConfigField[] = [
  { key: "vision_model_chain", label: "主视觉模型链", type: "text" },
  { key: "image_model_chain", label: "主图像模型链", type: "text" },
  { key: "model_auto_update", label: "自动跟踪最新模型", type: "boolean" },
];
const FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif';
const PALETTES = {
  light: { bg: "rgba(255,255,255,0.88)", sub: "rgba(0,0,0,0.04)", line: "rgba(0,0,0,0.09)", ink: "#1D1D1F", muted: "#6E6E73", accent: "#0071E3", ok: "#248A3D", err: "#D70015" },
  dark: { bg: "rgba(28,28,30,0.88)", sub: "rgba(255,255,255,0.07)", line: "rgba(255,255,255,0.12)", ink: "#F5F5F7", muted: "#98989D", accent: "#0A84FF", ok: "#30D158", err: "#FF453A" },
} as const;

async function reqJson<T>(f: typeof fetch, url: string, init: RequestInit = {}): Promise<T> {
  const res = await f(url, init);
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.detail === "string" ? data.detail : `请求失败 ${res.status}`);
  return data as T;
}

export function DiagnosticsSheet({
  open, onClose, apiBaseUrl, theme = "light", title = "服务诊断", models = [],
  configFields = DEFAULT_FIELDS, adminToken = "", onAdminTokenChange,
  onProbeComplete, onConfigSaved, onTrackAction, fetchImpl, children,
}: DiagnosticsSheetProps) {
  const [probing, setProbing] = useState(false);
  const [summary, setSummary] = useState<DiagnosticsProbeSummary | null>(null);
  const [liveModels, setLiveModels] = useState<DiagnosticsModelRow[]>(models);
  const [tokenInput, setTokenInput] = useState(adminToken);
  const [unlocked, setUnlocked] = useState(Boolean(adminToken));
  const [draft, setDraft] = useState<Record<string, unknown>>({});
  const [busy, setBusy] = useState<"unlock" | "save" | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const base = apiBaseUrl.replace(/\/+$/, "");
  const f = fetchImpl ?? fetch;

  useEffect(() => { if (models.length > 0) setLiveModels(models); }, [models]);
  useEffect(() => {
    setTokenInput(adminToken);
    const hasTok = Boolean(adminToken.trim());
    setUnlocked(hasTok);
    if (open && hasTok) {
      void reqJson<{ config?: Record<string, unknown> }>(f, `${base}/api/config`)
        .then((res) => setDraft(res.config ?? (res as Record<string, unknown>)))
        .catch(() => {});
    }
  }, [open, adminToken, base, f]);
  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => { if (ev.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  const pal = PALETTES[theme];
  const fieldStyle: CSSProperties = {
    width: "100%", minHeight: 44, borderRadius: 12, border: `1px solid ${pal.line}`,
    background: pal.sub, color: pal.ink, padding: "0 12px", fontSize: 13, boxSizing: "border-box",
  };

  const runProbe = async () => {
    setProbing(true); setNotice(null);
    onTrackAction?.("probe_executed", { admin_unlocked: unlocked });
    const started = Date.now();
    try {
      const health = await reqJson<Record<string, unknown>>(f, `${base}/health`);
      const healthLatencyMs = Math.max(1, Date.now() - started);
      const targets: DiagnosticsModelRow[] = liveModels.length > 0 ? liveModels : [
        health.active_vision_model ? { label: "视觉模型", kind: "vision", model: String(health.active_vision_model) } : null,
        health.active_image_model ? { label: "图像模型", kind: "image", model: String(health.active_image_model) } : null,
      ].filter((x): x is DiagnosticsModelRow => x !== null);
      if (targets.length > 0) setLiveModels(targets);

      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (tokenInput.trim()) headers["X-Admin-Token"] = tokenInput.trim();
      const probes = await Promise.all(targets.map(async (item): Promise<DiagnosticsProbeEntry> => {
        try {
          const r = await reqJson<Record<string, unknown>>(f, `${base}/api/models/probe`, {
            method: "POST", headers,
            body: JSON.stringify({ kind: item.kind, model: item.model, ...(item.reasoningEffort ? { reasoning_effort: item.reasoningEffort } : {}) }),
          });
          return { kind: item.kind, model: String(r.model ?? item.model), ok: Boolean(r.ok), latencyMs: typeof r.latency_ms === "number" ? r.latency_ms : undefined, error: typeof r.error === "string" ? r.error : undefined };
        } catch (e) {
          return { kind: item.kind, model: item.model, ok: false, error: (e as Error).message };
        }
      }));
      const next: DiagnosticsProbeSummary = { healthOk: Boolean(health.ok), version: typeof health.version === "string" ? health.version : undefined, healthLatencyMs, probes };
      setSummary(next); onProbeComplete?.(next);
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message || "探活失败" });
    } finally { setProbing(false); }
  };

  const unlockAdmin = async () => {
    const tok = tokenInput.trim();
    if (!tok) return setNotice({ ok: false, text: "请输入管理令牌" });
    setBusy("unlock"); setNotice(null);
    try {
      await reqJson(f, `${base}/health/detailed`, { headers: { "X-Admin-Token": tok } });
      const res = await reqJson<{ config?: Record<string, unknown> }>(f, `${base}/api/config`);
      setDraft(res.config ?? (res as Record<string, unknown>));
      setUnlocked(true); onAdminTokenChange?.(tok);
    } catch (e) {
      setUnlocked(false); setNotice({ ok: false, text: (e as Error).message || "令牌无效" });
    } finally { setBusy(null); }
  };

  const saveConfig = async () => {
    const tok = tokenInput.trim();
    if (!unlocked || !tok) return;
    setBusy("save"); setNotice(null);
    try {
      const patch: Record<string, unknown> = {};
      for (const field of configFields) if (field.key in draft) patch[field.key] = draft[field.key];
      await reqJson(f, `${base}/api/config`, {
        method: "PATCH", headers: { "Content-Type": "application/json", "X-Admin-Token": tok },
        body: JSON.stringify(patch),
      });
      const verified = await reqJson<{ config?: Record<string, unknown> }>(f, `${base}/api/config`);
      const cfg = verified.config ?? (verified as Record<string, unknown>);
      setDraft(cfg); onConfigSaved?.(cfg);
      onTrackAction?.("config_saved", { fields: Object.keys(patch).length });
      setNotice({ ok: true, text: "已保存并核对" });
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message || "保存失败" });
    } finally { setBusy(null); }
  };

  return (
    <div
      role="dialog" aria-modal="true" aria-labelledby="wi-diag-title" data-theme={theme}
      onClick={(ev) => ev.target === ev.currentTarget && onClose()}
      style={{ position: "fixed", inset: 0, zIndex: 60, display: "flex", alignItems: "center", justifyContent: "center", padding: 16, background: "rgba(0,0,0,0.36)", fontFamily: FONT }}
    >
      <section style={{ width: "min(440px, 100%)", maxHeight: "86vh", overflowY: "auto", borderRadius: 20, border: `1px solid ${pal.line}`, background: pal.bg, color: pal.ink, backdropFilter: "saturate(180%) blur(20px)", WebkitBackdropFilter: "saturate(180%) blur(20px)", boxShadow: "0 20px 50px rgba(0,0,0,0.22)", padding: 20, display: "flex", flexDirection: "column", gap: 16, fontVariantNumeric: "tabular-nums" }}>
        <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <h2 id="wi-diag-title" style={{ margin: 0, fontSize: 17, fontWeight: 600 }}>{title}</h2>
          <button type="button" aria-label="关闭" onClick={onClose} style={{ width: 44, height: 44, border: "none", borderRadius: 22, background: pal.sub, color: pal.muted, cursor: "pointer", fontSize: 18 }}>×</button>
        </header>

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: 13, color: pal.muted }}>
              {summary ? `${summary.healthOk ? "服务正常" : "服务异常"}${summary.version ? ` · v${summary.version}` : ""} · ${summary.healthLatencyMs}ms` : "运行状态"}
            </span>
            <button type="button" disabled={probing} onClick={runProbe} style={{ minHeight: 44, padding: "0 16px", borderRadius: 999, border: "none", background: pal.accent, color: "#FFFFFF", fontSize: 13, fontWeight: 600, cursor: "pointer", opacity: probing ? 0.6 : 1 }}>
              {probing ? "探活中" : "实时探活"}
            </button>
          </div>

          {liveModels.map((row) => {
            const p = summary?.probes.find((x) => x.kind === row.kind);
            return (
              <div key={`${row.kind}-${row.model}`} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "10px 12px", borderRadius: 12, background: pal.sub, fontSize: 13 }}>
                <span style={{ color: pal.muted, flexShrink: 0 }}>{row.label}</span>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.model}</span>
                {p && <span style={{ color: p.ok ? pal.ok : pal.err, flexShrink: 0 }}>{p.ok ? `${p.latencyMs ?? 0}ms` : "失败"}</span>}
              </div>
            );
          })}
        </div>

        {children}

        <div style={{ borderTop: `1px solid ${pal.line}`, paddingTop: 14, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
            <span style={{ fontWeight: 600 }}>管理配置</span>
            <span style={{ color: unlocked ? pal.ok : pal.muted }}>{unlocked ? "已解锁" : "未解锁"}</span>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <input type="password" aria-label="管理令牌" placeholder="输入管理令牌" value={tokenInput} onChange={(e) => setTokenInput(e.target.value)} style={{ ...fieldStyle, flex: 1 }} />
            <button type="button" disabled={busy === "unlock"} onClick={unlockAdmin} style={{ minHeight: 44, padding: "0 16px", borderRadius: 12, border: `1px solid ${pal.line}`, background: pal.sub, color: pal.ink, fontSize: 13, fontWeight: 500, cursor: "pointer" }}>
              {busy === "unlock" ? "校验中" : "解锁"}
            </button>
          </div>

          {unlocked && configFields.map((field) => (
            <label key={field.key} style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, color: pal.muted }}>
              <span>{field.label}</span>
              {field.type === "boolean" ? (
                <button type="button" role="switch" aria-checked={Boolean(draft[field.key])} onClick={() => setDraft((d) => ({ ...d, [field.key]: !d[field.key] }))} style={{ ...fieldStyle, textAlign: "left", cursor: "pointer" }}>
                  {draft[field.key] ? "已开启" : "已关闭"}
                </button>
              ) : field.type === "select" ? (
                <select value={String(draft[field.key] ?? "")} onChange={(e) => setDraft((d) => ({ ...d, [field.key]: e.target.value }))} style={fieldStyle}>
                  {(field.options ?? []).map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                </select>
              ) : (
                <input type={field.type === "number" ? "number" : "text"} min={field.min} max={field.max} step={field.step} value={String(draft[field.key] ?? "")} onChange={(e) => setDraft((d) => ({ ...d, [field.key]: field.type === "number" ? Number(e.target.value) : e.target.value }))} style={fieldStyle} />
              )}
            </label>
          ))}

          {unlocked && (
            <button type="button" disabled={busy === "save"} onClick={saveConfig} style={{ minHeight: 44, borderRadius: 12, border: "none", background: pal.accent, color: "#FFFFFF", fontSize: 14, fontWeight: 600, cursor: "pointer" }}>
              {busy === "save" ? "保存中" : "保存并核对"}
            </button>
          )}
          {notice && <p role="status" style={{ margin: 0, fontSize: 12, color: notice.ok ? pal.ok : pal.err }}>{notice.text}</p>}
        </div>
      </section>
    </div>
  );
}
