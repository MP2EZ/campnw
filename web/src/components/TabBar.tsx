import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { IconBell, IconSearch, IconTent, IconUser } from "../icons";
import { routeInfo, TAB_ROOT, type Tab } from "../lib/nativeNav";

/** The iOS app's bottom tab bar (FEAT-17). Each tab is a route with its own
 * page stack (FEAT-34): switching asks App to rebuild that tab's pages, and
 * tapping the tab you're on takes it back to its root. */
export function TabBar({
  onSelect,
  onReselect,
}: {
  onSelect: (tab: Tab) => void;
  onReselect: (tab: Tab) => void;
}) {
  const { pathname } = useLocation();
  const info = routeInfo(pathname);
  const typing = useTyping();

  // Typing hides the bar, so whatever sits on it (the chat input, the Map
  // pill, the page's bottom padding) drops to the keyboard instead.
  useEffect(() => {
    document.documentElement.classList.toggle("tabbar-hidden", typing);
    return () => document.documentElement.classList.remove("tabbar-hidden");
  }, [typing]);

  const tab = (id: Tab, label: string, icon: ReactNode) => {
    const current = info.tab === id;
    return (
      <Link
        to={TAB_ROOT[id]}
        replace
        className={`tab-bar-item${current ? " is-current" : ""}`}
        // The tab you're in, on its root or a page within it.
        aria-current={current ? (info.root ? "page" : "true") : undefined}
        onClick={(e: MouseEvent) => {
          e.preventDefault();
          if (current) onReselect(id);
          else onSelect(id);
        }}
      >
        <span className="tab-bar-icon">{icon}</span>
        <span className="tab-bar-label">{label}</span>
      </Link>
    );
  };

  return (
    <nav className="tab-bar" aria-label="Tabs" hidden={typing}>
      {tab("search", "Search", <IconSearch className="icon" />)}
      {tab("watchlist", "Watchlist", <IconBell className="icon" />)}
      {tab("trips", "Trips", <IconTent className="icon" />)}
      {tab("account", "Account", <IconUser className="icon" />)}
    </nav>
  );
}

const TEXT_INPUT = /^(INPUT|TEXTAREA|SELECT)$/;

/** True while a text field has focus. iOS has the keyboard up then, and a
 * fixed bar would float over it. */
function useTyping(): boolean {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const update = () => {
      const el = document.activeElement;
      setTyping(!!el && TEXT_INPUT.test(el.tagName) && !["checkbox", "radio", "button", "submit"].includes((el as HTMLInputElement).type));
    };
    // On focusout the next field isn't focused yet: check after it is.
    const later = () => setTimeout(update, 0);
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", later);
    return () => {
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", later);
    };
  }, []);
  return typing;
}
