import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DiagnosticsSheet } from "../src/diagnostics.js";

describe("wi-web-kit/diagnostics", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("probes /health and /api/models/probe and renders active models in light & dark mode", async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/health")) {
        return new Response(
          JSON.stringify({ ok: true, version: "1.0.0", active_vision_model: "v-1", active_image_model: "img-1" }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/models/probe")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        return new Response(
          JSON.stringify({ ok: true, kind: body.kind, model: body.model, latency_ms: body.kind === "vision" ? 85 : 140 }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 404 });
    });

    const onProbeComplete = vi.fn();
    const onClose = vi.fn();
    render(
      <DiagnosticsSheet
        open
        onClose={onClose}
        apiBaseUrl="https://api.example.com"
        theme="dark"
        models={[
          { label: "视觉模型", kind: "vision", model: "vision-pro" },
          { label: "图像模型", kind: "image", model: "image-gen-2" },
        ]}
        onProbeComplete={onProbeComplete}
        fetchImpl={fetchMock as unknown as typeof fetch}
      />,
    );

    expect(screen.getByRole("dialog").getAttribute("data-theme")).toBe("dark");
    expect(screen.getByText("vision-pro")).toBeTruthy();
    expect(screen.getByText("image-gen-2")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "实时探活" }));

    await waitFor(() => {
      expect(onProbeComplete).toHaveBeenCalledTimes(1);
    });
    expect(calls).toContain("GET https://api.example.com/health");
    expect(calls.filter((c) => c === "POST https://api.example.com/api/models/probe")).toHaveLength(2);
    expect(screen.getByText("85ms")).toBeTruthy();
    expect(screen.getByText("140ms")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("unlocks with admin token, patches /api/config, and verifies read-after-write", async () => {
    let serverConfig: Record<string, unknown> = {
      vision_model_chain: "v-old",
      image_model_chain: "img-old",
      model_auto_update: true,
    };
    const calls: Array<{ method: string; url: string; token: string | null }> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      const token = headers.get("X-Admin-Token");
      calls.push({ method, url, token });

      if (url.endsWith("/health/detailed")) {
        if (token !== "admin-secret") {
          return new Response(JSON.stringify({ detail: "管理令牌无效" }), { status: 401 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.endsWith("/api/config") && method === "GET") {
        return new Response(JSON.stringify({ ok: true, config: serverConfig }), { status: 200 });
      }
      if (url.endsWith("/api/config") && method === "PATCH") {
        const patch = JSON.parse(String(init?.body ?? "{}"));
        serverConfig = { ...serverConfig, ...patch, vision_model_chain: `${patch.vision_model_chain}-verified` };
        return new Response(JSON.stringify({ ok: true, config: serverConfig }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    });

    const onConfigSaved = vi.fn();
    const onAdminTokenChange = vi.fn();
    render(
      <DiagnosticsSheet
        open
        onClose={() => {}}
        apiBaseUrl="https://api.example.com"
        onAdminTokenChange={onAdminTokenChange}
        onConfigSaved={onConfigSaved}
        fetchImpl={fetchMock as unknown as typeof fetch}
      />,
    );

    const tokenInput = screen.getByLabelText("管理令牌");
    fireEvent.change(tokenInput, { target: { value: "wrong-token" } });
    fireEvent.click(screen.getByRole("button", { name: "解锁" }));
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toContain("管理令牌无效");
    });

    fireEvent.change(tokenInput, { target: { value: "admin-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "解锁" }));
    await waitFor(() => {
      expect(screen.getByText("已解锁")).toBeTruthy();
    });
    expect(onAdminTokenChange).toHaveBeenCalledWith("admin-secret");

    const visionInput = screen.getByLabelText("主视觉模型链") as HTMLInputElement;
    expect(visionInput.value).toBe("v-old");
    fireEvent.change(visionInput, { target: { value: "v-new" } });
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "保存并核对" }));

    await waitFor(() => {
      expect(onConfigSaved).toHaveBeenCalledTimes(1);
    });

    // Verify PATCH followed by read-after-write GET and server-verified value reflected in input
    const configCalls = calls.filter((c) => c.url.endsWith("/api/config")).map((c) => c.method);
    expect(configCalls).toEqual(["GET", "PATCH", "GET"]);
    expect(onConfigSaved).toHaveBeenCalledWith({
      vision_model_chain: "v-new-verified",
      image_model_chain: "img-old",
      model_auto_update: false,
    });
    expect((screen.getByLabelText("主视觉模型链") as HTMLInputElement).value).toBe("v-new-verified");
    expect(screen.getByRole("status").textContent).toBe("已保存并核对");
  });

  it("auto-discovers active models from /health when models prop is omitted", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/health")) {
        return new Response(
          JSON.stringify({ ok: true, version: "0.9.0", active_vision_model: "v-auto", active_image_model: "img-auto" }),
          { status: 200 },
        );
      }
      if (url.endsWith("/api/models/probe")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        return new Response(JSON.stringify({ ok: true, kind: body.kind, model: body.model, latency_ms: 52 }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    });

    render(
      <DiagnosticsSheet
        open
        onClose={() => {}}
        apiBaseUrl="https://api.example.com/"
        fetchImpl={fetchMock as unknown as typeof fetch}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "实时探活" }));
    await waitFor(() => {
      expect(screen.getByText("v-auto")).toBeTruthy();
      expect(screen.getByText("img-auto")).toBeTruthy();
    });
  });
});
