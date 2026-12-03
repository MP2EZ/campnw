import { describe, test, expect } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useDataTheme } from "../hooks/useDataTheme";

describe("useDataTheme (item 54)", () => {
  test("follows <html data-theme> as it changes", async () => {
    document.documentElement.setAttribute("data-theme", "light");
    const { result } = renderHook(() => useDataTheme());
    expect(result.current).toBe("light");
    await act(async () => {
      document.documentElement.setAttribute("data-theme", "dark");
      await Promise.resolve();
    });
    expect(result.current).toBe("dark");
  });
});
