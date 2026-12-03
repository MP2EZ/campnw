// Analytics consent (App Review 5.1.1(ii), item 14).
//
// The device's choice lives in PostHog's own opt-in/out storage. The iOS app
// starts opted out (opt_out_capturing_by_default in posthog-init.js) and asks
// once; the web keeps its opt-out model. A signed-in user's choice is also
// stored on their account so the server can honour it for the events it
// sends itself. A choice made on this device that the account hasn't saved
// yet (made while signed out, or its save failed) is the newest and goes to
// the account; otherwise the account's choice wins, since that's what the
// server acts on.
import { Capacitor } from "@capacitor/core";
import { getPosthog, track } from "../api";

export type Consent = "granted" | "denied" | "pending";
/** "pending": the app is asking and has no answer yet; the server treats
 * it as no (item 53). */
export type AccountConsent = "" | "granted" | "denied" | "pending";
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

// The last choice made on this device that the account hasn't confirmed.
const UNSYNCED_KEY = "campable-analytics-unsynced";

function unsynced(): "granted" | "denied" | null {
  try {
    const v = localStorage.getItem(UNSYNCED_KEY);
    return v === "granted" || v === "denied" ? v : null;
  } catch {
    return null;
  }
}

function setUnsynced(value: "granted" | "denied" | null) {
  try {
    if (value) localStorage.setItem(UNSYNCED_KEY, value);
    else localStorage.removeItem(UNSYNCED_KEY);
  } catch {
    // Storage unavailable: the account's choice wins at next sign-in.
  }
}

/** The person chose on this device: the prompt or a toggle. */
export function setConsent(granted: boolean, surface: string) {
  setUnsynced(granted ? "granted" : "denied");
  apply(granted, "user", surface);
}

/** The account saved `consent`. A newer choice made meanwhile stays unsaved. */
export function markConsentSaved(consent: "granted" | "denied") {
  if (unsynced() === consent) setUnsynced(null);
}

/** On sign-out: an unsaved choice belongs to the account that made it. */
export function clearUnsyncedConsent() {
  setUnsynced(null);
}

/**
 * Line this device up with the account after sign-in. Returns this device's
 * choice when the account should save it (an unsaved choice, or the account
 * has none yet); otherwise applies the account's choice and returns null.
 */
export function reconcileConsent(
  account: AccountConsent,
): "granted" | "denied" | "pending" | null {
  const mine = unsynced();
  if (mine) {
    if (mine !== account) return mine;
    setUnsynced(null);
    return null;
  }
  const local = getConsent();
  if (account === "granted" || account === "denied") {
    if (local !== account) apply(account === "granted", "account");
    return null;
  }
  if (local === "granted" || local === "denied") return local;
  // The app hasn't had an answer: tell the account, so the server's own
  // events wait too. The web's undecided state is its opt-out model, so it
  // never says this.
  if (local === "pending" && account === "" && Capacitor.isNativePlatform()) return "pending";
  return null;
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
