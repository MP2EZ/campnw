import { describe, test, expect } from "vitest";
import { routeInfo } from "../lib/nativeNav";

describe("routeInfo", () => {
  test.each([
    ["/", "search"],
    ["/watchlist", "watchlist"],
    ["/trips", "trips"],
    ["/account", "account"],
  ])("%s is the root of the %s tab", (path, tab) => {
    expect(routeInfo(path)).toEqual({ tab, root: true });
  });

  test.each([
    ["/trips/abc-123", "trips", "Trip", "/trips"],
    ["/about", "account", "About", "/account"],
    ["/pricing", "account", "Pricing", "/account"],
    ["/privacy", "account", "Privacy", "/account"],
    ["/terms", "account", "Terms", "/account"],
    ["/map", "search", "Map", "/"],
    ["/plan", "search", "Plan a trip", "/"],
    ["/shared/9f1c", "search", "Shared trip", "/"],
  ])("%s is a secondary page under %s", (path, tab, title, parent) => {
    expect(routeInfo(path)).toEqual({ tab, root: false, title, parent });
  });

  test("a trailing slash doesn't make a root a secondary page", () => {
    expect(routeInfo("/trips/")).toEqual({ tab: "trips", root: true });
  });

  test("an unknown path backs out to Search", () => {
    expect(routeInfo("/nope")).toEqual({ tab: "search", root: false, title: "", parent: "/" });
  });
});
