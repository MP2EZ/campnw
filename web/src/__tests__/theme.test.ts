import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import {
  applyInitialTheme,
  loadThemePref,
  saveThemePref,
  scrollBehavior,
  toggledPref,
  isDark,
} from "../lib/theme";

beforeEach(() => localStorage.clear());

describe("loadThemePref", () => {
  test("defaults to System", () => {
    expect(loadThemePref(false)).toBe("system");
  });

  test("reads a saved choice", () => {
    saveThemePref("dark");
    expect(loadThemePref(false)).toBe("dark");
  });

  test("ignores a junk value", () => {
    localStorage.setItem("campable-theme", "purple");
    expect(loadThemePref(true)).toBe("system");
  });

  // The old key was written on every load, first load included, so a value
  // matching the OS says nothing about a choice. One that differs does.
  test("an old dark-mode value matching the OS becomes System", () => {
    localStorage.setItem("campable-dark", "true");
    expect(loadThemePref(true)).toBe("system");
    expect(localStorage.getItem("campable-dark")).toBeNull();
  });

  test("an old dark-mode value against the OS stays that choice", () => {
    localStorage.setItem("campable-dark", "true");
    expect(loadThemePref(false)).toBe("dark");
    expect(localStorage.getItem("campable-theme")).toBe("dark");
    expect(localStorage.getItem("campable-dark")).toBeNull();
  });

  test("an old light value on a dark OS stays light", () => {
    localStorage.setItem("campable-dark", "false");
    expect(loadThemePref(true)).toBe("light");
  });
});

describe("isDark", () => {
  test.each([
    ["system", true, true],
    ["system", false, false],
    ["dark", false, true],
    ["light", true, false],
  ] as const)("%s on a %s OS is dark: %s", (pref, osDark, dark) => {
    expect(isDark(pref, osDark)).toBe(dark);
  });
});

describe("toggledPref (the web header's sun/moon)", () => {
  test("flips to the opposite of what's shown", () => {
    expect(toggledPref("system", false)).toBe("dark");
    expect(toggledPref("system", true)).toBe("light");
  });

  test("lands on System when the opposite is what the OS shows", () => {
    expect(toggledPref("dark", false)).toBe("system");
    expect(toggledPref("light", false)).toBe("dark");
    expect(toggledPref("dark", true)).toBe("light");
    expect(toggledPref("light", true)).toBe("system");
  });
});

describe("applyInitialTheme (item 21)", () => {
  const mq = (dark: boolean) =>
    vi.spyOn(window, "matchMedia").mockImplementation(
      (q: string) => ({ matches: q.includes("dark") ? dark : false }) as MediaQueryList,
    );

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
  });

  test("sets the theme before the first paint, following the device", () => {
    mq(true);
    applyInitialTheme();
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  test("a saved choice wins over the device", () => {
    mq(true);
    saveThemePref("light");
    applyInitialTheme();
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });
});

describe("scrollBehavior (item 21)", () => {
  afterEach(() => vi.restoreAllMocks());

  test("instant when the person asked for reduced motion", () => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (q: string) => ({ matches: q.includes("reduce") }) as MediaQueryList,
    );
    expect(scrollBehavior()).toBe("auto");
  });

  test("smooth otherwise", () => {
    vi.spyOn(window, "matchMedia").mockImplementation(() => ({ matches: false }) as MediaQueryList);
    expect(scrollBehavior()).toBe("smooth");
  });
});
