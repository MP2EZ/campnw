// Native build only (main.tsx imports it behind __NATIVE_BUILD__). posthog-js
// from npm, in its no-external variant: everything the app uses is bundled
// and nothing is downloaded as script at runtime. public/posthog-init.js
// leaves its config (token, proxy host, URL scrubbing) on
// window.__campablePosthog instead of loading PostHog's remote stub, so web
// and native share one config.
import posthog from "posthog-js/dist/module.no-external";

interface PendingPosthog {
  token: string;
  config: Record<string, unknown>;
}

export function initNativePosthog() {
  const w = window as unknown as {
    __campablePosthog?: PendingPosthog;
    posthog?: unknown;
  };
  const pending = w.__campablePosthog;
  if (!pending) return;
  posthog.init(pending.token, pending.config);
  // getPosthog() in api.ts reads window.posthog.
  w.posthog = posthog;
}
