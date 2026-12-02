import { describe, test, expect, beforeAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { markPersonalText } from "../lib/replayPrivacy";

// MAINT-40: replays mask inputs, but a typed origin address comes back as page
// text (the answer headline, the live region, the search bar's "Near …" label)
// and in attributes (the compact bar's aria-label). The recorder must mask the
// address wherever it shows up, and leave the rest of the page readable.
type TextFn = (text: string, el: Element | null) => string;
type AttrFn = (name: string, value: string, el: Element) => string;
type ReplayConfig = { maskTextSelector?: string; maskTextFn: TextFn; maskAttributeFn: AttrFn };

let replay: ReplayConfig;

beforeAll(() => {
  const src = readFileSync(resolve(__dirname, "../../public/posthog-init.js"), "utf8");
  const w = window as unknown as Record<string, unknown>;
  delete w.posthog;
  document.head.appendChild(document.createElement("script"));
  new Function(src)();
  const calls = (w.posthog as { _i: [string, { session_recording: ReplayConfig }][] })._i;
  replay = calls[0][1].session_recording;
});

beforeEach(() => {
  delete window.__campablePersonalText;
});

const el = () => document.createElement("span");

describe("replay text masking", () => {
  test("every text node goes through the mask function", () => {
    expect(replay.maskTextSelector).toBe("*");
  });

  test("masks a typed origin in the answer headline", () => {
    markPersonalText("123 Main St, Tacoma");
    const out = replay.maskTextFn("4 sites open this weekend within 2 hours of 123 Main St, Tacoma", el());
    expect(out).not.toContain("123 Main St");
    expect(out).toContain("4 sites open this weekend within 2 hours of ");
  });

  test("matches regardless of case", () => {
    markPersonalText("98 Elm Ave");
    expect(replay.maskTextFn("Near 98 ELM AVE", el())).not.toMatch(/elm/i);
  });

  test("masks every origin marked this session", () => {
    markPersonalText("98 Elm Ave");
    markPersonalText("12 Oak Rd");
    const out = replay.maskTextFn("from 98 Elm Ave, then 12 Oak Rd", el());
    expect(out).not.toMatch(/Elm|Oak/);
  });

  test("leaves text alone when nothing personal is in it", () => {
    markPersonalText("98 Elm Ave");
    expect(replay.maskTextFn("Near Seattle", el())).toBe("Near Seattle");
  });

  test("leaves all text alone before anything is marked", () => {
    expect(replay.maskTextFn("Ohanapecosh · 5 sites", el())).toBe("Ohanapecosh · 5 sites");
  });

  test("treats regex characters in an address literally", () => {
    markPersonalText("Unit (4) 1+1 St.");
    expect(replay.maskTextFn("Near Unit (4) 1+1 St.", el())).not.toContain("1+1");
    expect(replay.maskTextFn("Unit 4 11 Sts", el())).toBe("Unit 4 11 Sts");
  });
});

describe("replay attribute masking", () => {
  test("masks the origin in an aria-label", () => {
    markPersonalText("123 Main St");
    const out = replay.maskAttributeFn("aria-label", "Edit search: This weekend, Near 123 Main St · 2 people", el());
    expect(out).not.toContain("123 Main St");
    expect(out).toContain("Edit search: This weekend, Near ");
  });

  test("masks it in an option's value", () => {
    markPersonalText("123 Main St");
    expect(replay.maskAttributeFn("value", "123 Main St", document.createElement("option"))).not.toContain("Main");
  });

  test("leaves other attributes alone", () => {
    markPersonalText("123 Main St");
    expect(replay.maskAttributeFn("class", "sb-seg-value", el())).toBe("sb-seg-value");
  });
});
