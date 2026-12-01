import { describe, test, expect, beforeEach } from "vitest";
import { loadThemePref, saveThemePref, toggledPref, isDark } from "../lib/theme";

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
