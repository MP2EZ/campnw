import { useCallback, useEffect, useState } from "react";
import { getPosthog } from "../api";
import { onConsentChange, setConsent } from "../lib/analyticsConsent";

function capturing(): boolean | null {
  const optedOut = getPosthog()?.has_opted_out_capturing?.();
  return typeof optedOut === "boolean" ? !optedOut : null;
}

/** Whether this device sends analytics, and a setter for the toggles.
 * null while unknown (the web CDN stub before PostHog loads). */
export function useAnalyticsConsent(surface: string) {
  const [on, setOn] = useState<boolean | null>(null);

  useEffect(() => {
    // Reading PostHog's state is syncing with an external system; it can't
    // be a lazy initialiser because the web stub answers undefined until the
    // real library loads.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOn(capturing());
    return onConsentChange((consent) => setOn(consent === "granted"));
  }, []);

  const set = useCallback((next: boolean) => setConsent(next, surface), [surface]);
  return [on, set] as const;
}
