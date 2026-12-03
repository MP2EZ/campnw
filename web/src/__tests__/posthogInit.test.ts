import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test, vi } from "vitest";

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
  const leaky = "https://campable.co/?from_location=12+Elm+St%2C+Olympia&q=near+my+house&state=WA";
  const ADDRESS = /Elm|Olympia|near/i;

  function expectMasked(value: string, label: string) {
    expect(value, label).not.toMatch(ADDRESS);
    const url = new URL(value, "https://campable.co");
    expect(url.searchParams.get("from_location"), label).toBe("<masked>");
    expect(url.searchParams.get("q"), label).toBe("<masked>");
    expect(url.searchParams.get("state"), label).toBe("WA");
  }

  test("masks the address and question in the page URL", () => {
    const out = send({ $current_url: leaky });
    expectMasked((out.properties as Record<string, string>).$current_url, "$current_url");
  });

  test("masks the from param that API URLs use", () => {
    const out = send({ $current_url: "https://campable.co/api/search?from=1+Main+St&nights=2" });
    const value = (out.properties as Record<string, string>).$current_url;
    expect(value).not.toContain("Main");
    expect(value).toContain("nights=2");
  });

  // DEBUG-39: posthog-js 1.455 copies the session's first URL and referrer
  // onto every event as $session_entry_url / $session_entry_referrer.
  test("masks every URL property, including session entry URLs", () => {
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
      for (const key of urlKeys) expectMasked(bag[key], key);
    }
  });

  test("masks nested and relative URLs: autocapture links and web vitals", () => {
    const href = "/?from_location=12+Elm+St%2C+Olympia&q=near+my+house&state=WA";
    const out = send({
      $elements: [{ tag_name: "a", attr__href: href, $el_text: "Edit search" }],
      $elements_chain: `a.map-summary-edit:attr__href="${href}"href="${href}"nth-child="2"`,
      $web_vitals_LCP_event: { $current_url: leaky, navigationURL: leaky, value: 1200 },
    });
    const props = out.properties as {
      $elements: { attr__href: string; $el_text: string }[];
      $elements_chain: string;
      $web_vitals_LCP_event: { $current_url: string; navigationURL: string; value: number };
    };
    expectMasked(props.$elements[0].attr__href, "attr__href");
    expect(props.$elements[0].$el_text).toBe("Edit search");
    expect(props.$elements_chain).not.toMatch(ADDRESS);
    expect(props.$elements_chain).toContain("state=WA");
    expectMasked(props.$web_vitals_LCP_event.$current_url, "web vitals url");
    expectMasked(props.$web_vitals_LCP_event.navigationURL, "web vitals navigationURL");
    expect(props.$web_vitals_LCP_event.value).toBe(1200);
  });

  test("leaves strings without those params alone", () => {
    const props = { label: "from 1 Main St", $current_url: "https://campable.co/?state=WA&nights=2" };
    expect(send({ ...props }).properties).toEqual(props);
  });

  test("leaves non-URL values and missing properties alone", () => {
    expect(send({ $current_url: "not a url", n: 3, ok: true }).properties).toEqual({
      $current_url: "not a url",
      n: 3,
      ok: true,
    });
    expect(loadConfig().before_send({ event: "x" })).toEqual({ event: "x" });
  });

  // posthog-js builds some URLs (the /flags request's person properties) after
  // before_send would run, or never runs it on them; the SDK must mask those.
  test("has posthog-js mask the same params itself", () => {
    const config = loadConfig() as unknown as Record<string, unknown>;
    expect(config.mask_personal_data_properties).toBe(true);
    expect(config.custom_personal_data_properties).toEqual(
      expect.arrayContaining(["from", "from_location", "q"]),
    );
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

// Item 53: the app's upgrade link opens the site in a browser sheet; a person
// who didn't allow analytics in the app isn't tracked there either.
describe("posthog-init on the app's upgrade handoff", () => {
  function webConfig(search: string) {
    const w = window as unknown as { posthog?: { _i?: unknown[][] } };
    delete w.posthog;
    const code = readFileSync(resolve(__dirname, "../../public/posthog-init.js"), "utf8");
    new Function("location", code)({ protocol: "https:", hostname: "campable.co", search });
    return (w.posthog!._i![0] as [string, Record<string, unknown>])[1];
  }
  // Calls queued on the CDN stub after init, by method name.
  function queued(search: string): string[] {
    webConfig(search);
    const w = window as unknown as { posthog: unknown[] };
    return [...w.posthog].map((c) => (c as unknown[])[0] as string);
  }

  test("?analytics=off starts opted out, with no replay or flags", () => {
    expect(webConfig("?utm_source=ios_app&analytics=off")).toMatchObject({
      opt_out_capturing_by_default: true,
      disable_session_recording: true,
      advanced_disable_flags: true,
    });
  });

  test("?analytics=off is remembered, so Stripe's return page doesn't track", () => {
    expect(queued("?analytics=off")).toContain("opt_out_capturing");
  });

  test("?analytics=on clears an opt-out left by an earlier handoff", () => {
    const calls = queued("?analytics=on");
    expect(calls).toContain("clear_opt_in_out_capturing");
    expect(calls).not.toContain("opt_out_capturing");
  });

  test("otherwise the web's usual config", () => {
    expect(webConfig("?utm_source=ios_app").opt_out_capturing_by_default).toBeUndefined();
    expect(queued("?utm_source=ios_app")).toEqual([]);
  });
});
