import { Capacitor } from "@capacitor/core";
import { useAnalyticsConsent } from "../hooks/useAnalyticsConsent";

/** Per-device analytics switch on the privacy page. PostHog keeps the
 * choice on the device; a signed-in account keeps it too (item 14). */
export function AnalyticsOptOut() {
  const [on, setOn] = useAnalyticsConsent("privacy_page");
  // The privacy page is reachable from the iOS app's Account tab too.
  const where = Capacitor.isNativePlatform() ? "in this app" : "for this browser";

  if (on === null) {
    return (
      <p className="analytics-optout-status">
        Analytics status unavailable {where}.
      </p>
    );
  }

  return (
    <div className="analytics-optout">
      <button
        type="button"
        className="btn-secondary"
        onClick={() => setOn(!on)}
        aria-pressed={!on}
      >
        {on ? "Turn analytics off" : "Turn analytics back on"}
      </button>
      <span className="analytics-optout-status" role="status">
        {Capacitor.isNativePlatform()
          ? `Usage analytics are ${on ? "on" : "off"} ${where}.`
          : `Analytics and session replay are ${on ? "on" : "off"} ${where}.`}
      </span>
    </div>
  );
}
