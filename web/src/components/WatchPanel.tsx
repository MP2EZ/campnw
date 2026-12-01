import { memo, useCallback, useEffect, useRef, useState } from "react";
import { getWatches, deleteWatch, toggleWatch, track } from "../api";
import { IconPause, IconPlay, IconClose } from "../icons";
import type { WatchData } from "../api";
import { parseIsoDate } from "../lib/dates";
import { useAuth } from "../hooks/useAuth";
import { useBilling } from "../hooks/useBilling";
import { usePushNotifications } from "../hooks/usePushNotifications";
import { openAppSettings } from "../lib/nativePush";
import { PollDashboard } from "./PollDashboard";
import { ShareButton } from "./ShareButton";

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "Fri, Dec 18". */
const releaseDay = (iso: string) =>
  parseIsoDate(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

export const WatchPanel = memo(function WatchPanel({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { user } = useAuth();
  const [watches, setWatches] = useState<WatchData[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getWatches();
      setWatches(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load watches");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) refresh();
  }, [open, refresh]);

  // An alert arrived while the app is open: show the watchlist as it is now.
  useEffect(() => {
    if (!open) return;
    const onAlert = () => void refresh();
    window.addEventListener("campable:watch-alert", onAlert);
    return () => window.removeEventListener("campable:watch-alert", onAlert);
  }, [open, refresh]);

  const handleDelete = async (id: number) => {
    await deleteWatch(id);
    setWatches((prev) => prev.filter((w) => w.id !== id));
    track("watch_removed", { watch_id: id });
  };

  const handleToggle = async (id: number) => {
    const result = await toggleWatch(id);
    setWatches((prev) =>
      prev.map((w) => (w.id === id ? { ...w, enabled: result.enabled } : w))
    );
  };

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
          <h2 id="watch-panel-title">
            Watchlist
            <WatchLimitIndicator watchCount={watches.length} />
          </h2>
          <button className="watch-close" onClick={onClose} ref={closeRef} aria-label="Close watchlist">
            <IconClose className="icon-sm" />
          </button>
        </div>

        {loading && (
          <div className="watch-loading">
            <div className="thinking-dots">
              <span /><span /><span />
            </div>
          </div>
        )}
        {error && <p className="watch-error">{error}</p>}
        <PushReachRow count={watches.filter((w) => w.enabled).length} />

        {!loading && watches.length === 0 && (
          <div className="watch-empty">
            <p>No active watches.</p>
            <p className="watch-hint">
              Search for a campground, then click "Watch" to get notified when
              sites open up.
            </p>
          </div>
        )}

        <div className="watch-list">
          {watches.map((w) => {
            // A release reminder becomes a plain watch on release day.
            const reminder = w.watch_type === "release" && !!w.releases_on;
            const kind = reminder ? "reminder" : "watch";
            return (
              <div
                key={w.id}
                className={`watch-item ${!w.enabled || w.expired ? "paused" : ""}`}
              >
                <div className="watch-item-info">
                  <h3>
                    {w.name}
                    {w.watch_type === "template" && (
                      <span className="watch-template-badge">Search pattern</span>
                    )}
                    {reminder && <span className="watch-template-badge">Reminder</span>}
                  </h3>
                  <p className="watch-dates">
                    {w.start_date} → {w.end_date} · {w.min_nights}n min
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
                </div>
                <div className="watch-item-actions">
                  {user && <ShareButton watchId={w.id} />}
                  <button
                    className="watch-action-btn"
                    onClick={() => handleToggle(w.id)}
                    title={w.enabled ? "Pause" : "Resume"}
                    aria-label={`${w.enabled ? "Pause" : "Resume"} ${kind} for ${w.name}`}
                  >
                    {w.enabled ? <IconPause className="icon-sm" /> : <IconPlay className="icon-sm" />}
                  </button>
                  <button
                    className="watch-action-btn watch-delete"
                    onClick={() => handleDelete(w.id)}
                    title="Delete"
                    aria-label={`Delete ${kind} for ${w.name}`}
                  >
                    <IconClose className="icon-sm" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {user && <PollDashboard open={open} />}
      </div>
    </div>
  );
});


/**
 * "2/3 watches" indicator next to the Watchlist title for free users.
 * Hidden for Pro (unlimited) and when the limit isn't known yet.
 * Turns warning-coloured when the user is at the cap, surfacing the
 * upgrade prompt before they hit the 402.
 */
function WatchLimitIndicator({ watchCount }: { watchCount: number }) {
  const { watchLimit } = useBilling();
  if (watchLimit === null) return null;
  const atLimit = watchCount >= watchLimit;
  return (
    <span
      className={`watch-limit-indicator${atLimit ? " at-limit" : ""}`}
      aria-label={`${watchCount} of ${watchLimit} watches used`}
    >
      {watchCount}/{watchLimit}
    </span>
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
