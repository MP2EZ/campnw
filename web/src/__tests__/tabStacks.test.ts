import { describe, test, expect } from "vitest";
import { recordNav, entriesFor, type Stacks } from "../lib/tabStacks";

// Each step navigates from the previous step's path.
const walk = (steps: [string, "PUSH" | "REPLACE" | "POP"][], start: Stacks = {}) =>
  steps.reduce<[Stacks, string | undefined]>(
    ([s, from], [path, action]) => [recordNav(s, path, action, from), path],
    [start, undefined],
  )[0];

describe("recordNav", () => {
  test("a push onto a secondary page stacks it over its tab's root", () => {
    const s = walk([["/account", "REPLACE"], ["/about", "PUSH"]]);
    expect(s.account).toEqual(["/account", "/about"]);
  });

  test("a secondary page reached first (cold start) sits over its root", () => {
    const s = walk([["/trips/t1", "POP"]]);
    expect(s.trips).toEqual(["/trips", "/trips/t1"]);
  });

  test("arriving at a root resets that tab's stack", () => {
    const s = walk([["/account", "REPLACE"], ["/about", "PUSH"], ["/account", "POP"]]);
    expect(s.account).toEqual(["/account"]);
  });

  test("Back within a tab drops the pages above", () => {
    const s = walk([["/account", "REPLACE"], ["/about", "PUSH"], ["/privacy", "PUSH"], ["/about", "POP"]]);
    expect(s.account).toEqual(["/account", "/about"]);
  });

  test("forward to a page not in the stack adds it", () => {
    const s = walk([["/account", "REPLACE"], ["/about", "POP"]]);
    expect(s.account).toEqual(["/account", "/about"]);
  });

  test("a replace swaps the top page", () => {
    const s = walk([["/trips", "REPLACE"], ["/trips/a", "PUSH"], ["/trips/b", "REPLACE"]]);
    expect(s.trips).toEqual(["/trips", "/trips/b"]);
  });

  test("navigating in one tab leaves the others' stacks alone", () => {
    const s = walk([["/trips", "REPLACE"], ["/trips/a", "PUSH"], ["/account", "REPLACE"], ["/about", "PUSH"]]);
    expect(s.trips).toEqual(["/trips", "/trips/a"]);
    expect(s.account).toEqual(["/account", "/about"]);
  });

  // "Upgrade to Pro" on the Watchlist opens Pricing, an Account-tab page. It
  // is a jump, not where Account was left: Account still opens at its root.
  test("a page pushed from another tab doesn't join that tab's stack", () => {
    const s = walk([["/account", "REPLACE"], ["/watchlist", "REPLACE"], ["/pricing", "PUSH"]]);
    expect(s.account).toEqual(["/account"]);
  });

  test("a cross-tab jump drops what that tab had been left on", () => {
    const s = walk([["/account", "REPLACE"], ["/about", "PUSH"], ["/watchlist", "REPLACE"], ["/pricing", "PUSH"]]);
    expect(s.account).toEqual(["/account"]);
  });

  test("keeps the query string", () => {
    const s = walk([["/trips/a?day=2", "POP"]]);
    expect(s.trips).toEqual(["/trips", "/trips/a?day=2"]);
  });

  test("doesn't mutate the previous stacks", () => {
    const before: Stacks = { account: ["/account"] };
    recordNav(before, "/about", "PUSH");
    expect(before.account).toEqual(["/account"]);
  });
});

describe("entriesFor", () => {
  test("a tab never visited starts at its root", () => {
    expect(entriesFor({}, "trips")).toEqual(["/trips"]);
    expect(entriesFor({}, "watchlist")).toEqual(["/watchlist"]);
  });

  test("returns where the tab was left, root first", () => {
    expect(entriesFor({ account: ["/account", "/about", "/privacy"] }, "account"))
      .toEqual(["/account", "/about", "/privacy"]);
  });
});
