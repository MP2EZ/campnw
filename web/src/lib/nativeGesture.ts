import { Capacitor, registerPlugin } from "@capacitor/core";

/** The iOS shell's edge-swipe switch (FEAT-34, NavGesturePlugin in
 * SceneDelegate.swift). Off on a tab's root, where the one WebView history
 * would swipe into another tab; on for pages pushed within a tab. */
const NavGesture = registerPlugin<{ setBackGesture(opts: { enabled: boolean }): Promise<void> }>("NavGesture");

export function setBackGesture(enabled: boolean): void {
  if (!Capacitor.isNativePlatform()) return;
  NavGesture.setBackGesture({ enabled }).catch(() => {
    // A shell without the plugin keeps the gesture on, as before.
  });
}
