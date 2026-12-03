import { useEffect } from "react";
import { Capacitor } from "@capacitor/core";
import { StatusBar, Style } from "@capacitor/status-bar";

/** In the iOS app, keep the status bar's text readable on the app's theme:
 * light text on the dark theme, dark text on the light one. */
export function useNativeStatusBar(darkMode: boolean): void {
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    StatusBar.setStyle({ style: darkMode ? Style.Dark : Style.Light }).catch(() => {
      // Cosmetic: the system default stays.
    });
  }, [darkMode]);
}
