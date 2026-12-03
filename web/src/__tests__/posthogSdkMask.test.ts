import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";

// DEBUG-39: run the real posthog-js (the build the iOS app bundles) with the
// app's config on a page whose URL holds a typed address and question, and
// check that no request it sends, /flags included, carries either.
function appConfig() {
  const w = window as unknown as { __campablePosthog?: { config: Record<string, unknown> } };
  delete w.__campablePosthog;
  const code = readFileSync(resolve(__dirname, "../../public/posthog-init.js"), "utf8");
  new Function("location", code)({ protocol: "capacitor:", hostname: "localhost" });
  return w.__campablePosthog!.config;
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
  localStorage.clear();
  document.cookie.split(";").forEach((c) => {
    document.cookie = `${c.split("=")[0].trim()}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  });
});

test("no request carries the address or question", async () => {
  window.history.replaceState(null, "", "/?from_location=12+Elm+St%2C+Olympia&q=near+my+house&state=WA");
  const bodies: string[] = [];
  const fetchMock = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
    bodies.push(typeof init?.body === "string" ? init.body : String(init?.body ?? ""));
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetchMock);
  // posthog-js keeps a reference to fetch from load time, so load it now.
  vi.resetModules();
  const { PostHog } = await import("posthog-js/dist/module.no-external");

  // A named init returns the instance it configured.
  const ph = new PostHog().init(
    "phc_test",
    {
      ...appConfig(),
      // The app has flags off; the web (same config) doesn't, and /flags is
      // the request this masking exists for.
      advanced_disable_flags: false,
      api_host: "https://ph.test",
      disable_compression: true,
      request_batching: false,
      persistence: "memory",
      api_transport: "fetch",
    },
    "debug39",
  )!;
  // The app sends nothing until the person allows analytics (item 14).
  ph.opt_in_capturing({ captureEventName: false });
  ph.capture("$pageview");
  ph.capture("search_run", { nights: 2 });
  await vi.waitFor(() => {
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/flags"))).toBe(true);
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/e/"))).toBe(true);
  });

  // /flags sends the initial page URL as a person property; before_send never
  // sees it, so this is the request the SDK-side masking exists for.
  const flagsIndex = fetchMock.mock.calls.findIndex(([u]) => String(u).includes("/flags"));
  const flagsBody = decodeURIComponent(bodies[flagsIndex]);
  expect(flagsBody).toContain("$initial_current_url");
  expect(flagsBody).toContain("from_location=<masked>");

  const all = decodeURIComponent(bodies.join("\n").replace(/\+/g, " "));
  expect(all).toContain("<masked>");
  expect(all).not.toMatch(/Elm|Olympia|near my house/i);
  expect(all).toContain("state=WA");
});

test("the app sends no events before the person allows analytics", async () => {
  const fetchMock = vi.fn(async () =>
    new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  vi.resetModules();
  const { PostHog } = await import("posthog-js/dist/module.no-external");

  // A named init returns the instance it configured.
  const ph = new PostHog().init(
    "phc_test",
    {
      ...appConfig(),
      api_host: "https://ph.test",
      request_batching: false,
      persistence: "memory",
      api_transport: "fetch",
    },
    "consent14",
  )!;
  expect(ph.get_explicit_consent_status()).toBe("pending");
  ph.capture("$pageview");
  ph.capture("search_run", { nights: 2 });
  await new Promise((r) => setTimeout(r, 200));
  expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/e/"))).toBe(false);
  // No /flags either: it would carry the person's id and properties.
  ph.identify("42");
  await new Promise((r) => setTimeout(r, 200));
  expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/flags"))).toBe(false);
});
