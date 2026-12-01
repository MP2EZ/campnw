import { describe, test, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";

const native = vi.hoisted(() => ({ on: true, setStyle: vi.fn(async () => {}) }));

vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => native.on } }));
vi.mock("@capacitor/status-bar", () => ({
  StatusBar: { setStyle: native.setStyle },
  Style: { Dark: "DARK", Light: "LIGHT", Default: "DEFAULT" },
}));

import { useNativeStatusBar } from "../hooks/useNativeStatusBar";

beforeEach(() => {
  native.on = true;
  native.setStyle.mockClear();
});

describe("useNativeStatusBar", () => {
  test("dark theme gets light status bar text", () => {
    renderHook(() => useNativeStatusBar(true));
    expect(native.setStyle).toHaveBeenCalledWith({ style: "DARK" });
  });

  test("light theme gets dark status bar text", () => {
    renderHook(() => useNativeStatusBar(false));
    expect(native.setStyle).toHaveBeenCalledWith({ style: "LIGHT" });
  });

  test("follows a theme change", () => {
    const { rerender } = renderHook(({ dark }) => useNativeStatusBar(dark), {
      initialProps: { dark: false },
    });
    rerender({ dark: true });
    expect(native.setStyle).toHaveBeenLastCalledWith({ style: "DARK" });
  });

  test("does nothing on the web", () => {
    native.on = false;
    renderHook(() => useNativeStatusBar(true));
    expect(native.setStyle).not.toHaveBeenCalled();
  });

  test("a plugin failure doesn't throw", async () => {
    native.setStyle.mockRejectedValueOnce(new Error("not implemented"));
    expect(() => renderHook(() => useNativeStatusBar(true))).not.toThrow();
  });
});
