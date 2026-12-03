import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { getWatches, deleteWatch, toggleWatch, track } from "../api";
import { IconPause, IconPlay, IconClose, IconTrash } from "../icons";
import type { WatchData } from "../api";
import { formatDateRange, parseIsoDate } from "../lib/dates";
import { requestSignIn } from "../lib/signIn";
import { useAuth } from "../hooks/useAuth";
import { useBilling } from "../hooks/useBilling";
import { usePushNotifications } from "../hooks/usePushNotifications";
import { openAppSettings } from "../lib/nativePush";
import { PollDashboard } from "./PollDashboard";
import { ShareButton } from "./ShareButton";
import { onReconnect } from "../lib/network";

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "Fri, Dec 18". */
const releaseDay = (iso: string) =>
  parseIsoDate(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

/** The web's watchlist sheet. The iOS app shows the same list as the
 * Watchlist tab's page (pages/WatchlistPage.tsx, FEAT-34). */
export const WatchPanel = memo(function WatchPanel({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  // Move focus into the panel on open; give it back to the opener on close.
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement;
    closeRef.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && document.contains(opener)) opener.focus();
    };
  }, [open]);

  // Trap focus inside panel
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key !== "Tab" || !panelRef.current) return;
      const focusable = panelRef.current.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="watch-overlay" onClick={onClose}>
      <div
        className="watch-panel"
        onClick={(e) => e.stopPropagation()}
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="watch-panel-title"
      >
        <div className="watch-panel-header">
          <h2 id="watch-panel-title" tabIndex={-1}>Watchlist</h2>
          <button className="watch-close" onClick={onClose} ref={closeRef} aria-label="Close watchlist">
            <IconClose className="icon-sm" />
          </button>
        </div>
        <WatchlistBody active={open} itemHeading="h3" titleId="watch-panel-title" onNavigate={onClose} />
      </div>
    </div>
  );
});

/** The watchlist itself, shared by the web sheet and the app's tab page:
 * the limit, the alerts prompt, the watches and the checks summary. */
export function WatchlistBody({
  active,
  itemHeading,
  titleId,
  onNavigate,
}: {
  /** Load (and reload on alerts) while true. */
  active: boolean;
  itemHeading: "h2" | "h3";
  /** The heading focus returns to when the last watch is deleted. */
  titleId: string;
  /** Called when a link in the list leaves it (the sheet closes). */
  onNavigate?: () => void;
}) {
  const { user } = useAuth();
  const [watches, setWatches] = useState<WatchData[]>([]);
  // The empty state waits for a load that succeeded, never a failed one.
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [rowError, setRowError] = useState<{ id: number; message: string } | null>(null);
  const [confirming, setConfirming] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const listRef = useRef<HTMLUListElement>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setWatches(await getWatches());
      setLoaded(true);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) refresh();
  }, [active, refresh]);

  // A failed load tries again when the connection returns (item 19).
  useEffect(() => {
    if (!active || !loadFailed) return;
    return onReconnect(() => void refresh());
  }, [active, loadFailed, refresh]);

  // An alert arrived while the app is open: show the watchlist as it is now.
  useEffect(() => {
    if (!active) return;
    const onAlert = () => void refresh();
    window.addEventListener("campable:watch-alert", onAlert);
    return () => window.removeEventListener("campable:watch-alert", onAlert);
  }, [active, refresh]);

  const handleDelete = async (w: WatchData) => {
    const index = watches.findIndex((x) => x.id === w.id);
    try {
      await deleteWatch(w.id);
    } catch {
      setRowError({ id: w.id, message: "Couldn't delete. Try again." });
      return;
    }
    setConfirming(null);
    setRowError(null);
    setWatches((prev) => prev.filter((x) => x.id !== w.id));
    setAnnouncement(`Deleted ${kindOf(w)} for ${w.name}`);
    track("watch_removed", { watch_id: w.id });
    // Focus the row that took its place, or the title when none is left.
    requestAnimationFrame(() => {
      const headings = listRef.current?.querySelectorAll<HTMLElement>(".watch-item-name");
      const next = headings?.[Math.min(index, headings.length - 1)];
      (next ?? document.getElementById(titleId))?.focus();
    });
  };

  const handleToggle = async (w: WatchData) => {
    try {
      const result = await toggleWatch(w.id);
      setRowError(null);
      setWatches((prev) => prev.map((x) => (x.id === w.id ? { ...x, enabled: result.enabled } : x)));
    } catch {
      setRowError({ id: w.id, message: `Couldn't ${w.enabled ? "pause" : "resume"}. Try again.` });
    }
  };

  const Heading = itemHeading;

  return (
    <>
      <div aria-live="polite" className="sr-only">{announcement}</div>
      {loaded && !loadFailed && <WatchLimitIndicator watchCount={watches.length} onNavigate={onNavigate} />}

      {loading && !loaded && (
        <div className="watch-loading" role="status">
          <div className="thinking-dots" aria-hidden="true">
            <span /><span /><span />
          </div>
          <span className="sr-only">Loading watchlist</span>
        </div>
      )}
      {loadFailed && (
        <div className="watch-error" role="alert">
          <p>Couldn't load your watchlist.</p>
          <button type="button" className="watch-push-action" onClick={() => void refresh()}>
            Try again
          </button>
        </div>
      )}
      <PushReachRow count={watches.filter((w) => w.enabled).length} />

      {loaded && watches.length === 0 && (
        <div className="watch-empty">
          <p>No watches yet</p>
          <p className="watch-hint">
            Watch a full campground to hear when a site frees up, or get a
            reminder the morning booking opens.
          </p>
          <Link to="/" replace className="watch-push-action watch-empty-cta" onClick={onNavigate}>
            Find a campground
          </Link>
        </div>
      )}

      {!user && watches.length > 0 && (
        <div className="watch-push-row watch-signin-row">
          <p>Sign in to keep your watches on all your devices.</p>
          <button type="button" className="watch-push-action" onClick={() => requestSignIn("watchlist_tab")}>
            Sign in
          </button>
        </div>
      )}

      <ul className="watch-list" ref={listRef}>
        {watches.map((w) => {
          // A release reminder becomes a plain watch on release day.
          const reminder = w.watch_type === "release" && !!w.releases_on;
          const kind = kindOf(w);
          return (
            <li
              key={w.id}
              className={`watch-item ${!w.enabled || w.expired ? "paused" : ""}`}
            >
              <div className="watch-item-info">
                <Heading className="watch-item-name" tabIndex={-1}>
                  {w.name}
                  {w.watch_type === "template" && (
                    <span className="watch-template-badge">Search pattern</span>
                  )}
                  {reminder && <span className="watch-template-badge">Reminder</span>}
                </Heading>
                <p className="watch-dates">
                  {formatDateRange(w.start_date, w.end_date)} · {w.min_nights}+ {w.min_nights === 1 ? "night" : "nights"}
                </p>
                {reminder && w.releases_on && (
                  <p className="watch-days">Booking opens {releaseDay(w.releases_on)} · push at 6:55 am PT</p>
                )}
                {w.days_of_week && (
                  <p className="watch-days">
                    {w.days_of_week.map((d) => DAY_NAMES[d]).join(", ")}
                  </p>
                )}
                {w.expired ? (
                  <span className="watch-paused-badge">Past</span>
                ) : !w.enabled && (
                  <span className="watch-paused-badge">Paused</span>
                )}
                {rowError?.id === w.id && (
                  <p className="watch-row-error" role="alert">{rowError.message}</p>
                )}
              </div>
              {confirming === w.id ? (
                <ConfirmDelete
                  name={w.name}
                  kind={kind}
                  onConfirm={() => void handleDelete(w)}
                  onCancel={() => { setConfirming(null); setRowError(null); }}
                />
              ) : (
                <div className="watch-item-actions">
                  {user && <ShareButton watchId={w.id} />}
                  <button
                    className="watch-action-btn"
                    onClick={() => void handleToggle(w)}
                    title={w.enabled ? "Pause" : "Resume"}
                    aria-label={`${w.enabled ? "Pause" : "Resume"} ${kind} for ${w.name}`}
                  >
                    {w.enabled ? <IconPause className="icon-sm" /> : <IconPlay className="icon-sm" />}
                  </button>
                  <button
                    className="watch-action-btn watch-delete"
                    onClick={() => setConfirming(w.id)}
                    title="Delete"
                    aria-label={`Delete ${kind} for ${w.name}`}
                  >
                    <IconTrash className="icon-sm" />
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {user && <PollDashboard open={active} />}
    </>
  );
}

const kindOf = (w: WatchData) => (w.watch_type === "release" && !!w.releases_on ? "reminder" : "watch");

/** A delete can't be undone (re-creating a watch loses its baseline and share
 * link), so the row asks first. Focus starts on Cancel. */
function ConfirmDelete({
  name,
  kind,
  onConfirm,
  onCancel,
}: {
  name: string;
  kind: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => cancelRef.current?.focus(), []);
  return (
    <div className="watch-item-actions" role="group" aria-label={`Delete ${kind} for ${name}?`}>
      <button type="button" className="watch-action-btn watch-confirm-delete" onClick={onConfirm}>
        Delete
      </button>
      <button type="button" className="watch-action-btn" onClick={onCancel} ref={cancelRef}>
        Cancel
      </button>
    </div>
  );
}


/** "2 of 3 watches used" for free users, under the title: hidden for Pro
 * (unlimited) and until the limit is known. At the cap it offers Pro before
 * the next watch hits the 402. */
function WatchLimitIndicator({ watchCount, onNavigate }: { watchCount: number; onNavigate?: () => void }) {
  const { watchLimit } = useBilling();
  if (watchLimit === null) return null;
  const atLimit = watchCount >= watchLimit;
  return (
    <p className={`watch-limit-indicator${atLimit ? " at-limit" : ""}`}>
      {watchCount} of {watchLimit} watches used
      {atLimit && (
        <>
          {" · "}
          <Link to="/pricing" onClick={onNavigate}>Upgrade to Pro</Link>
        </>
      )}
    </p>
  );
}

/** iOS app only: a watch is useless if alerts can't reach this phone. People
 * whose watches were made on the web never see the watch sheet's ask, so the
 * watchlist asks too, and gives a way back after "Don't Allow". */
function PushReachRow({ count }: { count: number }) {
  const push = usePushNotifications();
  if (!push.native || count === 0) return null;
  if (push.alerts === "on" || push.alerts === "setting-up") return null;
  const watches = count === 1 ? "Your watch" : `Your ${count} watches`;
  return (
    <div className="watch-push-row" role="status">
      {push.alerts === "failed" ? (
        <>
          <p>Couldn't set up alerts on this phone, so {count === 1 ? "your watch" : "your watches"} can't reach you yet.</p>
          <button type="button" className="watch-push-action" onClick={() => void push.subscribe()}>
            Retry
          </button>
        </>
      ) : push.alerts === "off" ? (
        <>
          <p>{watches} can't reach this phone. Notifications are off for Campable.</p>
          <button type="button" className="watch-push-action" onClick={openAppSettings}>
            Open Settings
          </button>
        </>
      ) : (
        <>
          <p>Sites go in minutes. Allow notifications so {count === 1 ? "your watch" : "your watches"} can reach this phone.</p>
          <button type="button" className="watch-push-action" onClick={() => void push.subscribe()}>
            Allow notifications
          </button>
        </>
      )}
    </div>
  );
}
