import { describe, test, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Web session replays record network requests (capture_performance is on in
// the PostHog project). Search URLs carry the typed origin address and the
// natural-language query, so the recorded URL must lose its query string.
type Req = { name?: string; isInitial?: boolean };
type Mask = (r: Req) => Req | null | undefined;

let mask: Mask;

beforeAll(() => {
  const src = readFileSync(resolve(__dirname, "../../public/posthog-init.js"), "utf8");
  const w = window as unknown as Record<string, unknown>;
  delete w.posthog;
  document.head.appendChild(document.createElement("script"));
  new Function(src)();
  const calls = (w.posthog as { _i: [string, { session_recording: { maskCapturedNetworkRequestFn: Mask } }][] })._i;
  mask = calls[0][1].session_recording.maskCapturedNetworkRequestFn;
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
