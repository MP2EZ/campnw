import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { KNOWN_BASE_KEYS } from "../lib/bases";

// SEC-16: custom origin addresses and free-text queries in the page URL must
// not reach PostHog. Runs the real public/posthog-init.js against a stub.
function loadConfig() {
  const init = vi.fn();
  (window as unknown as { posthog: unknown }).posthog = { __SV: 1, init };
  const code = readFileSync(resolve(__dirname, "../../public/posthog-init.js"), "utf8");
  new Function(code)();
  return init.mock.calls[0][1] as {
    before_send: (e: Record<string, unknown>) => Record<string, unknown>;
  };
}

describe("posthog-init before_send", () => {
  const send = (props: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    loadConfig().before_send({ event: "$pageview", properties: props, ...extra });

  test("redacts a custom from address and the q text", () => {
    const out = send({
      $current_url: "https://campable.co/?from_location=12+Elm+St%2C+Olympia&q=near+my+house&state=WA",
    });
    const url = new URL((out.properties as Record<string, string>).$current_url);
    expect(url.searchParams.get("from_location")).toBe("custom");
    expect(url.searchParams.get("q")).toBe("redacted");
    expect(url.searchParams.get("state")).toBe("WA");
  });

  test("keeps a known base", () => {
    const out = send({ $referrer: "https://campable.co/?from_location=seattle" });
    expect((out.properties as Record<string, string>).$referrer).toContain("from_location=seattle");
  });

  test("scrubs person initial URLs too", () => {
    const out = send({}, { $set_once: { $initial_current_url: "https://campable.co/?from=1+Main+St" } });
    expect((out.$set_once as Record<string, string>).$initial_current_url).toContain("from=custom");
  });

  // DEBUG-39: posthog-js 1.455 copies the session's first URL and referrer
  // onto every event as $session_entry_url / $session_entry_referrer.
  test("scrubs every URL property, including session entry URLs", () => {
    const leaky = "https://campable.co/?from=12+Elm+St%2C+Olympia&q=near+my+house&state=WA";
    const urlKeys = [
      "$current_url",
      "$referrer",
      "$session_entry_url",
      "$session_entry_referrer",
      "$initial_current_url",
      "$initial_referrer",
      "$some_future_url",
    ];
    const props = () => Object.fromEntries(urlKeys.map((k) => [k, leaky]));
    const out = send(props(), { $set: props(), $set_once: props() });
    for (const bag of [out.properties, out.$set, out.$set_once] as Record<string, string>[]) {
      for (const key of urlKeys) {
        expect(bag[key], key).not.toMatch(/Elm|Olympia|near/i);
        const url = new URL(bag[key]);
        expect(url.searchParams.get("from"), key).toBe("custom");
        expect(url.searchParams.get("q"), key).toBe("redacted");
        expect(url.searchParams.get("state"), key).toBe("WA");
      }
    }
  });

  test("leaves a non-URL string that mentions an address alone", () => {
    const out = send({ label: "from=1 Main St" });
    expect((out.properties as Record<string, string>).label).toBe("from=1 Main St");
  });

  test("leaves non-URL values and missing properties alone", () => {
    expect(send({ $current_url: "not a url" }).properties).toEqual({ $current_url: "not a url" });
    expect(loadConfig().before_send({ event: "x" })).toEqual({ event: "x" });
  });

  test("its base list matches the app's", () => {
    const code = readFileSync(resolve(__dirname, "../../public/posthog-init.js"), "utf8");
    const list = code.match(/KNOWN_BASES = \[([^\]]*)\]/)![1];
    expect(list.match(/[a-z]+/g)!.sort()).toEqual([...KNOWN_BASE_KEYS].sort());
  });
});

// MAINT-15: in the Capacitor shell the remote stub (array.full.js) must not
// load. The config is handed to the bundled SDK instead.
describe("posthog-init in the native shell", () => {
  function runAt(loc: { protocol: string; hostname: string }) {
    const w = window as unknown as { posthog?: unknown; __campablePosthog?: unknown };
    delete w.posthog;
    delete w.__campablePosthog;
    const before = document.scripts.length;
    const code = readFileSync(resolve(__dirname, "../../public/posthog-init.js"), "utf8");
    new Function("location", code)(loc);
    return { w, addedScripts: document.scripts.length - before };
  }

  test("loads no remote script and leaves the config for the bundled SDK", () => {
    const { w, addedScripts } = runAt({ protocol: "capacitor:", hostname: "localhost" });
    expect(addedScripts).toBe(0);
    expect(w.posthog).toBeUndefined();
    const pending = w.__campablePosthog as { token: string; config: Record<string, unknown> };
    expect(pending.token).toMatch(/^phc_/);
    expect(pending.config).toMatchObject({
      api_host: "https://campable.co/ingest",
      disable_external_dependency_loading: true,
      disable_session_recording: true,
      disable_surveys: true,
    });
    expect(typeof pending.config.before_send).toBe("function");
  });

  test("web still installs the stub and initializes it", () => {
    // The stub inserts its loader before the page's first <script>.
    document.head.appendChild(document.createElement("script"));
    const { w, addedScripts } = runAt({ protocol: "https:", hostname: "campable.co" });
    expect(addedScripts).toBe(1);
    expect(w.__campablePosthog).toBeUndefined();
    expect(w.posthog).toBeDefined();
  });
});
