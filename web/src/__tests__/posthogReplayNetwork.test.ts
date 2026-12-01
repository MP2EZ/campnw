import { describe, test, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Web session replays record network requests (capture_performance is on in
// the PostHog project). Search URLs carry the typed origin address and the
// natural-language query, so the recorded URL must lose its query string.
type Req = { name?: string; isInitial?: boolean };
type Mask = (r: Req) => Req | null | undefined;
type PhEvent = { event: string; properties: Record<string, unknown> };
type BeforeSend = (e: PhEvent) => PhEvent | null;

let mask: Mask;
let beforeSend: BeforeSend;

beforeAll(() => {
  const src = readFileSync(resolve(__dirname, "../../public/posthog-init.js"), "utf8");
  const w = window as unknown as Record<string, unknown>;
  delete w.posthog;
  document.head.appendChild(document.createElement("script"));
  new Function(src)();
  const calls = (w.posthog as {
    _i: [string, { session_recording: { maskCapturedNetworkRequestFn: Mask }; before_send: BeforeSend }][];
  })._i;
  mask = calls[0][1].session_recording.maskCapturedNetworkRequestFn;
  beforeSend = calls[0][1].before_send;
});

describe("replay network capture", () => {
  test("drops the query string from a search request", () => {
    const out = mask({ name: "https://campable.co/api/search/stream?from_location=123+Main+St&q=near+me" });
    expect(out?.name).toBe("https://campable.co/api/search/stream");
  });

  test("drops it from the initial page entry too", () => {
    const out = mask({ name: "https://campable.co/?from=123%20Main%20St", isInitial: true });
    expect(out?.name).toBe("https://campable.co/");
  });

  test("leaves a URL without a query alone", () => {
    expect(mask({ name: "https://campable.co/api/watches" })?.name).toBe("https://campable.co/api/watches");
  });
});

describe("replay page URL", () => {
  // rrweb's Meta event (type 4) records the page URL, and a search page's URL
  // holds the typed origin address.
  test("drops the query string from a Meta event's href", () => {
    const meta = { type: 4, data: { href: "https://campable.co/?from=123%20Main%20St&q=x", width: 1, height: 1 } };
    const other = { type: 3, data: { source: 1 } };
    const out = beforeSend({ event: "$snapshot", properties: { $snapshot_data: [meta, other] } });
    const data = out?.properties.$snapshot_data as { type: number; data: { href?: string } }[];
    expect(data[0].data.href).toBe("https://campable.co/");
    expect(data[1]).toEqual(other);
  });

  test("drops it from the recorder's $url_changed custom event", () => {
    const custom = { type: 5, data: { tag: "$url_changed", payload: { href: "https://campable.co/?from=98%20Elm%20Ave" } } };
    const out = beforeSend({ event: "$snapshot", properties: { $snapshot_data: [custom] } });
    const data = out?.properties.$snapshot_data as { data: { payload: { href: string } } }[];
    expect(data[0].data.payload.href).toBe("https://campable.co/");
  });

  test("leaves other events' properties to the URL scrub", () => {
    const out = beforeSend({ event: "$pageview", properties: { $current_url: "https://campable.co/?from=seattle&state=WA" } });
    expect(out?.properties.$current_url).toBe("https://campable.co/?from=<masked>&state=WA");
  });
});
