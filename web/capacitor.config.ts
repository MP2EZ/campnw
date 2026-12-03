import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "co.campable.app",
  appName: "Campable",
  // `npm run build:native` output (the web build plus a CSP <meta> and bundled
  // posthog-js). `npx cap sync` copies it into the native project. No
  // `server.url` and no `allowNavigation`: the WebView runs only this bundled
  // code, served from capacitor://localhost (MAINT-15, App Review 2.5.2).
  webDir: "dist-native",
  ios: {
    // Match the app's themed background so the launch-to-content transition
    // doesn't flash white.
    backgroundColor: "#f5f5f0",
    // Edge to edge: the page draws under the status bar and home indicator
    // and clears them itself with env(safe-area-inset-*), which this mode
    // reports. The sticky header and the tab bar extend their themed
    // background into those strips (FEAT-17). "always" inset the scroll
    // view instead, which left a fixed cream strip under the tab bar in dark
    // mode and inset the bottom twice.
    contentInset: "never",
  },
  plugins: {
    // The WebView shrinks to the space above the keyboard, so full-height
    // layouts (the planner's chat input, sign-in) stay in view while typing
    // (item 20). TabBar already hides while a field has focus. The strip
    // behind the keyboard takes the page's background (dark mode too).
    Keyboard: {
      resize: "native",
      autoBackdropColor: "dom",
    },
    PushNotifications: {
      // Show watch alerts while the app is open too. No badge: an alert is
      // stale within minutes, so a count would only mislead.
      presentationOptions: ["sound", "banner", "list"],
    },
  },
};

export default config;
