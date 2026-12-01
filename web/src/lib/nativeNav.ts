/** Where a route sits in the iOS app's tab structure (FEAT-17): which tab it
 * belongs to, whether it is that tab's root, and for a secondary page the
 * title its header shows and where Back goes when there is no history (a
 * cold start from a push alert or a universal link). */
export type Tab = "search" | "watchlist" | "trips" | "account";

export type RouteInfo =
  | { tab: Tab; root: true }
  | { tab: Tab; root: false; title: string; parent: string };

const ROOTS: Record<string, Tab> = {
  "/": "search",
  "/watchlist": "watchlist",
  "/trips": "trips",
  "/account": "account",
};

const SECONDARY: [RegExp, Tab, string][] = [
  [/^\/trips\/[^/]+$/, "trips", "Trip"],
  [/^\/about$/, "account", "About"],
  [/^\/pricing$/, "account", "Pricing"],
  [/^\/privacy$/, "account", "Privacy"],
  [/^\/terms$/, "account", "Terms"],
  [/^\/map$/, "search", "Map"],
  [/^\/plan$/, "search", "Plan a trip"],
  [/^\/shared\/[^/]+$/, "search", "Shared trip"],
];

export const TAB_ROOT: Record<Tab, string> = {
  search: "/",
  watchlist: "/watchlist",
  trips: "/trips",
  account: "/account",
};

export function routeInfo(pathname: string): RouteInfo {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const rootTab = ROOTS[path];
  if (rootTab) return { tab: rootTab, root: true };
  for (const [re, tab, title] of SECONDARY) {
    if (re.test(path)) return { tab, root: false, title, parent: TAB_ROOT[tab] };
  }
  return { tab: "search", root: false, title: "", parent: "/" };
}
