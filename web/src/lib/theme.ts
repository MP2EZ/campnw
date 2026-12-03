import { Capacitor } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";
/** The app's appearance choice (FEAT-34): System follows the device. */
export type ThemePref = "system" | "light" | "dark";

const KEY = "campable-theme";
const OLD_KEY = "campable-dark";

const isPref = (v: unknown): v is ThemePref => v === "system" || v === "light" || v === "dark";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function saveThemePref(pref: ThemePref): void {
  try {
    localStorage.setItem(KEY, pref);
  } catch {
    // Private mode: the choice lasts this session.
  }
  // The iOS shell reads this at launch, before the page exists, to pick
  // its background (SceneDelegate.swift, item 54).
  if (Capacitor.isNativePlatform()) {
    void Preferences.set({ key: KEY, value: pref }).catch(() => {});
  }
}

/** The saved choice, System by default. The old boolean key was written on
 * every load, first load included, so it only counts as a choice where it
 * disagrees with the OS; either way it is replaced. */
export function loadThemePref(osDark: boolean): ThemePref {
  const saved = read(KEY);
  if (isPref(saved)) return saved;
  const old = read(OLD_KEY);
  if (old === null) return "system";
  const pref: ThemePref = (old === "true") === osDark ? "system" : old === "true" ? "dark" : "light";
  saveThemePref(pref);
  try {
    localStorage.removeItem(OLD_KEY);
  } catch {
    // Harmless: KEY now wins.
  }
  return pref;
}

export function isDark(pref: ThemePref, osDark: boolean): boolean {
  return pref === "system" ? osDark : pref === "dark";
}

/** The web header's two-state toggle: show the opposite of what's on screen,
 * and store System when that is what the device shows anyway. */
export function toggledPref(pref: ThemePref, osDark: boolean): ThemePref {
  const nextDark = !isDark(pref, osDark);
  return nextDark === osDark ? "system" : nextDark ? "dark" : "light";
}

/** Run before React renders: the theme is on <html> for the first paint,
 * so a dark-mode device never flashes the light page (item 21). */
export function applyInitialTheme(): void {
  const osDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const pref = loadThemePref(osDark);
  const dark = isDark(pref, osDark);
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  // Keep the shell's copy current for a choice made before it existed.
  if (Capacitor.isNativePlatform()) {
    void Preferences.set({ key: KEY, value: pref }).catch(() => {});
  }
}

/** "smooth", unless the person asked iOS (or the OS) to reduce motion. */
export function scrollBehavior(): ScrollBehavior {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}
