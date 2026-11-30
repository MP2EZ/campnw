import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { IconBell, IconSearch, IconTent, IconUser } from "../icons";
import { routeInfo, TAB_ROOT, type Tab } from "../lib/nativeNav";

type RouteTab = Exclude<Tab, "watchlist">;

/** The iOS app's bottom tab bar (FEAT-17). Search, Trips and Account are
 * routes; Watchlist opens the watchlist sheet, so it is a button. Tapping the
 * tab you're on takes that tab back to its root. */
export function TabBar({
  onWatchlist,
  onReselect,
}: {
  onWatchlist: () => void;
  onReselect: (tab: RouteTab) => void;
}) {
  const { pathname } = useLocation();
  const info = routeInfo(pathname);
  const typing = useTyping();

  const tab = (id: RouteTab, label: string, icon: ReactNode) => {
    const current = info.tab === id;
    return (
      <Link
        to={TAB_ROOT[id]}
        replace
        className={`tab-bar-item${current ? " is-current" : ""}`}
        aria-current={current && info.root ? "page" : undefined}
        onClick={(e: MouseEvent) => {
          if (!current) return;
          e.preventDefault();
          onReselect(id);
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
      <button type="button" className="tab-bar-item" aria-haspopup="dialog" onClick={onWatchlist}>
        <span className="tab-bar-icon"><IconBell className="icon" /></span>
        <span className="tab-bar-label">Watchlist</span>
      </button>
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
