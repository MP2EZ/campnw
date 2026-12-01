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
    // Inset the WebView's scroll view for the safe area so content clears the
    // status bar / Dynamic Island. Default 'never' renders edge-to-edge under
    // the status bar (and env(safe-area-inset-*) reports 0 in this setup).
    contentInset: "always",
  },
  plugins: {
    PushNotifications: {
      // Show watch alerts while the app is open too. No badge: an alert is
      // stale within minutes, so a count would only mislead.
      presentationOptions: ["sound", "banner", "list"],
    },
  },
};

export default config;
