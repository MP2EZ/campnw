import { routeInfo, TAB_ROOT, type Tab } from "./nativeNav";

/** Each iOS tab's own page stack, root first, as iOS tab bars keep them
 * (FEAT-34). The WebView has one history, so the app records where each tab
 * was left and rebuilds that tab's pages when you switch back to it. */
export type Stacks = Partial<Record<Tab, string[]>>;

export type NavAction = "PUSH" | "REPLACE" | "POP";

/** The stacks after the router lands on `path` (pathname + search). */
export function recordNav(stacks: Stacks, path: string, action: NavAction): Stacks {
  const pathname = path.split("?")[0];
  const info = routeInfo(pathname);
  if (info.root) return { ...stacks, [info.tab]: [path] };

  const stack = [...(stacks[info.tab] ?? [TAB_ROOT[info.tab]])];
  if (action === "REPLACE" && stack.length > 1) {
    stack[stack.length - 1] = path;
  } else if (action === "POP" && stack.includes(path)) {
    stack.length = stack.lastIndexOf(path) + 1;
  } else if (stack[stack.length - 1] !== path) {
    stack.push(path);
  }
  return { ...stacks, [info.tab]: stack };
}

/** The pages to rebuild when switching to `tab`: its root, then where it
 * was left. */
export function entriesFor(stacks: Stacks, tab: Tab): string[] {
  return stacks[tab] ?? [TAB_ROOT[tab]];
}
