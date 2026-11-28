import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSchemaUrlCodec,
  createUrlStateSync,
  paramBoolean,
  paramEnum,
  paramNumber,
  paramString,
  paramStringList,
} from "../src/url-state.js";

interface DemoState {
  view: "compare" | "original" | "heatmap";
  theme: "light" | "dark";
  strength: number;
  lockBg: boolean;
  sample: string;
  tags: string[];
}

const demoCodec = createSchemaUrlCodec<DemoState>({
  view: paramEnum(["compare", "original", "heatmap"] as const, "compare"),
  theme: paramEnum(["light", "dark"] as const, "light"),
  strength: paramNumber(0.65, { min: 0.1, max: 1, decimals: 2 }),
  lockBg: paramBoolean(true),
  sample: paramString("", { maxLength: 32 }),
  tags: paramStringList(["a"], { allowed: ["a", "b", "c"] }),
});

describe("wi-web-kit/url-state", () => {
  beforeEach(() => {
    window.history.replaceState({ hostAnchor: "keep-me", step: 7 }, "", "/");
  });

  it("parses, clamps, and omits default values on serialize", () => {
    const sync = createUrlStateSync(demoCodec);
    const parsed = sync.parse("?view=heatmap&theme=dark&strength=5&lockBg=0&tags=b,invalid,c");
    expect(parsed).toEqual({
      view: "heatmap",
      theme: "dark",
      strength: 1,
      lockBg: false,
      sample: "",
      tags: ["b", "c"],
    });

    // Default state produces empty query string
    expect(
      sync.serialize({
        view: "compare",
        theme: "light",
        strength: 0.65,
        lockBg: true,
        sample: "",
        tags: ["a"],
      }),
    ).toBe("");

    expect(sync.serialize(parsed)).toBe("?view=heatmap&theme=dark&strength=1.00&lockBg=0&tags=b%2Cc");
  });

  it("preserves existing history.state across pushState and replaceState and skips no-op writes", () => {
    const sync = createUrlStateSync(demoCodec, { stateKey: "demoUrlState" });
    const pushSpy = vi.spyOn(window.history, "pushState");
    const replaceSpy = vi.spyOn(window.history, "replaceState");

    const next: DemoState = {
      view: "original",
      theme: "dark",
      strength: 0.8,
      lockBg: true,
      sample: "studio-1",
      tags: ["a"],
    };

    expect(sync.write(next, "push")).toBe(true);
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe("?view=original&theme=dark&strength=0.80&sample=studio-1");
    expect(window.history.state).toMatchObject({
      hostAnchor: "keep-me",
      step: 7,
      demoUrlState: next,
    });

    // Identical URL write is a no-op
    expect(sync.write(next, "push")).toBe(false);
    expect(pushSpy).toHaveBeenCalledTimes(1);

    // replaceState preserves previous keys too
    const replaced = { ...next, theme: "light" as const };
    expect(sync.write(replaced, "replace")).toBe(true);
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(window.history.state).toMatchObject({
      hostAnchor: "keep-me",
      step: 7,
      demoUrlState: replaced,
    });
  });

  it("notifies subscribers on popstate and unsubscribes cleanly", () => {
    const sync = createUrlStateSync(demoCodec);
    const received: DemoState[] = [];
    const unsubscribe = sync.subscribe((s) => received.push(s));

    window.history.replaceState(window.history.state, "", "/?view=heatmap&theme=dark");
    window.dispatchEvent(new PopStateEvent("popstate"));

    expect(received).toHaveLength(1);
    expect(received[0].view).toBe("heatmap");
    expect(received[0].theme).toBe("dark");

    unsubscribe();
    window.history.replaceState(window.history.state, "", "/?view=original");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(received).toHaveLength(1);
  });
});
