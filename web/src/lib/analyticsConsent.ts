// Analytics consent (App Review 5.1.1(ii), item 14).
//
// The device's choice lives in PostHog's own opt-in/out storage. The iOS app
// starts opted out (opt_out_capturing_by_default in posthog-init.js) and asks
// once; the web keeps its opt-out model. A signed-in user's choice is also
// stored on their account so the server can honour it for the events it
// sends itself. Once the account has a choice, it wins over the device's:
// that's what the server acts on, so the device follows it.
import { getPosthog, track } from "../api";

export type Consent = "granted" | "denied" | "pending";
export type AccountConsent = "" | "granted" | "denied";
/** "user": changed on this device. "account": adopted from the account. */
export type ConsentSource = "user" | "account";

type Listener = (consent: "granted" | "denied", source: ConsentSource) => void;
const listeners = new Set<Listener>();

export function onConsentChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** This device's explicit choice; null while PostHog (or, on the web, the
 * real library behind the CDN stub) isn't loaded. */
export function getConsent(): Consent | null {
  const status = getPosthog()?.get_explicit_consent_status?.();
  return status === "granted" || status === "denied" || status === "pending"
    ? status
    : null;
}

function apply(granted: boolean, source: ConsentSource, surface?: string) {
  const ph = getPosthog();
  if (!ph) return;
  if (granted) {
    // Our own event says where the choice was made; PostHog's $opt_in
    // would only duplicate it.
    ph.opt_in_capturing?.({ captureEventName: false });
    if (surface) track("analytics_opt_in", { surface });
  } else {
    // Before opting out, or the event never leaves. (From the app's
    // default opted-out state it can't leave either way.)
    if (surface) track("analytics_opt_out", { surface });
    ph.opt_out_capturing?.();
  }
  const consent = granted ? "granted" : "denied";
  listeners.forEach((l) => l(consent, source));
}

/** The person chose on this device: the prompt or a toggle. */
export function setConsent(granted: boolean, surface: string) {
  apply(granted, "user", surface);
}

/**
 * Line this device up with the account after sign-in. Applies the account's
 * choice when it has one; returns this device's choice when the account has
 * none yet (the caller saves it to the account), else null.
 */
export function reconcileConsent(account: AccountConsent): "granted" | "denied" | null {
  const local = getConsent();
  if (account) {
    if (local !== account) apply(account === "granted", "account");
    return null;
  }
  return local === "granted" || local === "denied" ? local : null;
}

/** PostHog's reset() (on sign-out) also clears the consent choice, which in
 * the app means silently opting out a device that said yes, and on the web
 * opting back in one that said no. Put the device's choice back. */
export function resetAnalyticsKeepingConsent() {
  const ph = getPosthog();
  if (!ph) return;
  const before = getConsent();
  ph.reset();
  if (before === "granted") ph.opt_in_capturing?.({ captureEventName: false });
  else if (before === "denied") ph.opt_out_capturing?.();
}
