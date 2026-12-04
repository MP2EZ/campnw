import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FIX_MAX_AGE_MS, HERE, apiOrigin, clearHereFix, hereFix, isHere, locate, setHereFix,
} from "../lib/nearMe";
import { markPersonalText } from "../lib/replayPrivacy";

afterEach(() => clearHereFix());

describe("the here origin", () => {
  it("is a placeholder; the position lives only in memory", () => {
    expect(isHere(HERE)).toBe(true);
    expect(isHere("seattle")).toBe(false);
    expect(isHere(undefined)).toBe(false);
  });

  it("rounds a fix to two decimals for the API", () => {
    setHereFix(47.60621, -122.33207);
    expect(hereFix()).toBe("@47.61,-122.33");
    expect(apiOrigin(HERE)).toBe("@47.61,-122.33");
  });

  it("keeps two decimals for small and negative values", () => {
    setHereFix(-0.004, 0.1);
    expect(hereFix()).toBe("@0.00,0.10");
  });

  it("passes other origins through", () => {
    setHereFix(47.6, -122.3);
    expect(apiOrigin("seattle")).toBe("seattle");
    expect(apiOrigin("123 Main St")).toBe("123 Main St");
    expect(apiOrigin(undefined)).toBeUndefined();
  });

  it("forgets a fix after ten minutes", () => {
    vi.useFakeTimers();
    try {
      setHereFix(47.6, -122.3);
      vi.advanceTimersByTime(FIX_MAX_AGE_MS - 1);
      expect(hereFix()).toBe("@47.60,-122.30");
      vi.advanceTimersByTime(2);
      expect(hereFix()).toBeNull();
      expect(apiOrigin(HERE)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("isn't added to the replay mask, which would mask 'Where'", () => {
    delete window.__campablePersonalText;
    markPersonalText(HERE);
    expect(window.__campablePersonalText ?? []).not.toContain(HERE);
  });

  it("has no API origin without a fix (a reload or a shared link)", () => {
    expect(apiOrigin(HERE)).toBeUndefined();
  });
});

describe("locate on the web", () => {
  const geo = (impl: (ok: PositionCallback, err: PositionErrorCallback) => void) =>
    ({ getCurrentPosition: vi.fn(impl) }) as unknown as Geolocation;

  it("stores a rounded fix", async () => {
    const g = geo((ok) => ok({ coords: { latitude: 45.523, longitude: -122.676 } } as GeolocationPosition));
    await expect(locate({ native: false, web: g })).resolves.toEqual({ ok: true });
    expect(hereFix()).toBe("@45.52,-122.68");
  });

  it("reports a refusal as denied", async () => {
    const g = geo((_, err) => err({ code: 1 } as GeolocationPositionError));
    await expect(locate({ native: false, web: g })).resolves.toEqual({ ok: false, reason: "denied" });
    expect(hereFix()).toBeNull();
  });

  it("reports a timeout or no signal as unavailable", async () => {
    const g = geo((_, err) => err({ code: 3 } as GeolocationPositionError));
    await expect(locate({ native: false, web: g })).resolves.toEqual({ ok: false, reason: "unavailable" });
  });

  it("is unavailable without the API", async () => {
    await expect(locate({ native: false, web: undefined })).resolves.toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("locate in the app", () => {
  const plugin = (over: Partial<{
    check: string; request: string; position: () => Promise<unknown>;
  }> = {}) => ({
    checkPermissions: vi.fn(async () => ({ location: over.check ?? "granted", coarseLocation: "granted" })),
    requestPermissions: vi.fn(async () => ({ location: over.request ?? "granted", coarseLocation: "granted" })),
    getCurrentPosition: vi.fn(over.position ?? (async () => ({ coords: { latitude: 47.6062, longitude: -122.3321 } }))),
  });

  it("asks only when the answer isn't known yet", async () => {
    const p = plugin({ check: "prompt" });
    await expect(locate({ native: true, plugin: p })).resolves.toEqual({ ok: true });
    expect(p.requestPermissions).toHaveBeenCalledOnce();
    expect(hereFix()).toBe("@47.61,-122.33");
  });

  it("doesn't ask again once granted", async () => {
    const p = plugin();
    await locate({ native: true, plugin: p });
    expect(p.requestPermissions).not.toHaveBeenCalled();
  });

  it("is denied when refused before, without asking or reading", async () => {
    const p = plugin({ check: "denied" });
    await expect(locate({ native: true, plugin: p })).resolves.toEqual({ ok: false, reason: "denied" });
    expect(p.requestPermissions).not.toHaveBeenCalled();
    expect(p.getCurrentPosition).not.toHaveBeenCalled();
  });

  it("is denied when the prompt is refused", async () => {
    const p = plugin({ check: "prompt", request: "denied" });
    await expect(locate({ native: true, plugin: p })).resolves.toEqual({ ok: false, reason: "denied" });
  });

  it.each(["OS-PLUG-GLOC-0003", "OS-PLUG-GLOC-0007", "OS-PLUG-GLOC-0008"])(
    "treats plugin error %s as denied", async (code) => {
      const p = plugin({ position: async () => { throw Object.assign(new Error("x"), { code }); } });
      await expect(locate({ native: true, plugin: p })).resolves.toEqual({ ok: false, reason: "denied" });
    });

  it("treats a timeout as unavailable", async () => {
    const p = plugin({ position: async () => { throw Object.assign(new Error("x"), { code: "OS-PLUG-GLOC-0010" }); } });
    await expect(locate({ native: true, plugin: p })).resolves.toEqual({ ok: false, reason: "unavailable" });
  });
});
