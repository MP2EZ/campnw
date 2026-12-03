import { describe, test, expect, beforeEach } from "vitest";
import { markPersonalText } from "../lib/replayPrivacy";

beforeEach(() => {
  delete window.__campablePersonalText;
});

describe("markPersonalText", () => {
  test("remembers a typed origin for the replay recorder", () => {
    markPersonalText("123 Main St");
    expect(window.__campablePersonalText).toEqual(["123 Main St"]);
  });

  test("trims it and keeps one copy", () => {
    markPersonalText("  123 Main St ");
    markPersonalText("123 Main St");
    expect(window.__campablePersonalText).toEqual(["123 Main St"]);
  });

  test("skips the home bases the form offers, which aren't personal", () => {
    markPersonalText("seattle");
    markPersonalText("Bend");
    markPersonalText("Bend, OR");
    markPersonalText("jackson, wy");
    expect(window.__campablePersonalText ?? []).toEqual([]);
  });

  test("skips empty and very short values, which would mask ordinary words", () => {
    markPersonalText("");
    markPersonalText(undefined);
    markPersonalText(null);
    markPersonalText("WA");
    expect(window.__campablePersonalText ?? []).toEqual([]);
  });
});
