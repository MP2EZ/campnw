import { useOnline } from "../hooks/useOnline";
import { requestRetry } from "../lib/network";

/** Shown while the device has no connection (item 19). Screens that failed
 * load again on their own when it returns; Retry asks them to try now. The
 * live region stays mounted so VoiceOver announces the change. */
export function OfflineBanner() {
  const online = useOnline();
  return (
    <div className={online ? "offline-banner-slot" : "offline-banner"} role="status">
      {!online && (
        <>
          <span>You're offline. Searches and alerts need a connection.</span>
          <button type="button" className="offline-banner-retry" onClick={requestRetry}>
            Retry
          </button>
        </>
      )}
    </div>
  );
}
