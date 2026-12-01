import { useCallback, useEffect, useRef } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { routeInfo, type Tab } from "../lib/nativeNav";
import { entriesFor, recordNav, type Stacks } from "../lib/tabStacks";
import { setBackGesture } from "../lib/nativeGesture";

/** iOS tab navigation (FEAT-34): each tab keeps its own pages, and the edge
 * swipe only walks back within a tab. Returns the tab switcher. */
export function useTabNavigation(native: boolean): (tab: Tab) => void {
  const location = useLocation();
  const navType = useNavigationType();
  const navigate = useNavigate();
  const stacks = useRef<Stacks>({});

  useEffect(() => {
    if (!native) return;
    stacks.current = recordNav(stacks.current, location.pathname + location.search, navType);
    // location.key changes on every navigation, the only thing to track.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [native, location.key]);

  const root = routeInfo(location.pathname).root;
  useEffect(() => {
    if (native) setBackGesture(!root);
  }, [native, root]);

  // Replace the page you're on with the tab's root, then push back the pages
  // you left it on, so Back and the swipe walk that tab's pages only.
  return useCallback((tab: Tab) => {
    const [first, ...rest] = entriesFor(stacks.current, tab);
    navigate(first, { replace: true });
    for (const path of rest) navigate(path);
  }, [navigate]);
}
