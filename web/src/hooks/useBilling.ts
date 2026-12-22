/** Billing tier state and actions (checkout, portal, refresh), shared via context. */

import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Capacitor } from "@capacitor/core";
import { Browser } from "@capacitor/browser";
import {
  getBillingStatus,
  getPosthog,
  track,
  openBillingPortal,
  startCheckout,
  type BillingStatus,
} from "../api";
import { pollUntilChanged } from "../lib/pollUntilChanged";
import { useAuth } from "./useAuth";
import { getConsent } from "../lib/analyticsConsent";
import { onReconnect } from "../lib/network";

interface BillingContextValue {
  status: BillingStatus | null;
  loading: boolean;
  /** The last load failed; `status` may be stale or null (item 19). While
   * `status` is null the plan is unknown, and `isPro` false doesn't mean Free. */
  failed: boolean;
  isPro: boolean;
  /** null means unlimited (Pro); a number is the free-tier cap. */
  watchLimit: number | null;
  /** Re-fetch /api/billing/status. Call after returning from Stripe. */
  refresh: () => Promise<void>;
  /** Start checkout and redirect the browser. Throws if Stripe unconfigured. */
  startCheckout: () => Promise<void>;
  /** Open Stripe Customer Portal in the same tab. */
  openPortal: () => Promise<void>;
}

interface LoadResult {
  forUser: number | undefined;
  status: BillingStatus | null;
  failed: boolean;
}

const BillingContext = createContext<BillingContextValue | null>(null);

// Checkout waits for its webhook before redirecting back; the Portal does
// not, so a status read on return usually predates the cancel. ~29s total.
const PORTAL_RETURN_POLL_MS = [2_000, 4_000, 8_000, 15_000] as const;

const statusKey = (s: BillingStatus) =>
  `${s.subscription_status}|${s.subscription_expires_at}|${s.is_pro}`;

function stripBillingParam(params: URLSearchParams) {
  params.delete("billing");
  const newSearch = params.toString();
  window.history.replaceState(
    {},
    "",
    window.location.pathname + (newSearch ? `?${newSearch}` : ""),
  );
}

export function BillingProvider({ children }: { children: ReactNode }) {
  const { user, loading: authLoading } = useAuth();
  const userId = user?.id;
  // The last load, and whose it was (undefined: signed out). A sign-in,
  // sign-out or account switch must not leave the previous one's plan on
  // screen, neither while the new load runs nor after it fails (item 65).
  const [loaded, setLoaded] = useState<LoadResult | null>(null);
  const mine = loaded && loaded.forUser === userId ? loaded : null;
  const status = mine?.status ?? null;
  const failed = mine?.failed ?? false;
  const loading = mine === null;
  const userIdRef = useRef(userId);
  // Declared before the load effect below, so it runs first.
  useEffect(() => { userIdRef.current = userId; }, [userId]);

  const apply = useCallback((s: BillingStatus, forUser: number | undefined) => {
    if (forUser !== userIdRef.current) return;
    setLoaded({ forUser, status: s, failed: false });
    // Registering plan as a super property makes every subsequent event
    // segmentable by tier without touching any individual call site.
    getPosthog()?.register({
      plan: s.is_pro ? "pro" : "free",
      subscription_status: s.subscription_status,
    });
  }, []);

  const load = useCallback(async (): Promise<BillingStatus | null> => {
    const forUser = userIdRef.current;
    try {
      const s = await getBillingStatus();
      if (forUser !== userIdRef.current) return null;
      apply(s, forUser);
      return s;
    } catch {
      // Unreachable or failing: keep what we last knew. Falling back to Free
      // showed a paying user "7 of 3 watches · Upgrade to Pro" (item 19).
      // Loaded again when the connection returns.
      if (forUser !== userIdRef.current) return null;
      setLoaded((prev) => ({
        forUser,
        status: prev && prev.forUser === forUser ? prev.status : null,
        failed: true,
      }));
      return null;
    }
  }, [apply]);

  const refresh = useCallback(async () => {
    await load();
  }, [load]);

  useEffect(() => {
    if (!failed) return;
    return onReconnect(() => void load());
  }, [failed, load]);

  // Initial fetch and re-fetch on auth state change (login/logout flips
  // the relevant subscription_status on the user record).
  useEffect(() => {
    if (authLoading) return;
    refresh();
  }, [user?.id, authLoading, refresh]);

  // Handle return from Stripe Checkout success: refresh once when the
  // ?billing=success query param is present, then strip it from the URL.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("billing") === "success") {
      track("checkout_returned", { outcome: "success" });
      refresh();
      stripBillingParam(params);
    }
  }, [refresh]);

  // Return from the Customer Portal (cancel, reactivate, card update).
  // Waits for auth: a read made before the session resolves returns the
  // anonymous shape, and the first signed-in read would then count as the
  // change and end polling before the webhook had landed. Stripping the
  // param makes this one-shot across the auth re-runs.
  useEffect(() => {
    if (authLoading || userId == null) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("billing") !== "portal") return;
    track("portal_returned", {});
    stripBillingParam(params);
    // No cleanup/cancel: BillingProvider wraps the app for the page's
    // lifetime, and under StrictMode a cancel-on-cleanup would kill the poll
    // in dev while the re-run finds the param already stripped.
    load().then((first) => {
      if (!first) return;
      return pollUntilChanged({
        initial: first,
        fetchOnce: getBillingStatus,
        delaysMs: PORTAL_RETURN_POLL_MS,
        onValue: (s) => apply(s, userId),
        key: statusKey,
      });
    });
    // Keyed on the id, not the user object, so a token refresh doesn't
    // re-run this.
  }, [authLoading, userId, load, apply]);

  const handleStartCheckout = useCallback(async () => {
    // The native app sells nothing in-app (no StoreKit IAP). Send users to the web pricing page in the system browser to upgrade as a
    // web session. No backend checkout call from native.
    if (Capacitor.isNativePlatform()) {
      // The browser sheet has its own cookie jar and no link to the app's
      // PostHog id, so it only carries the person's answer: off for no or
      // not yet, on to clear an earlier off (item 53; posthog-init.js).
      const allowed = getConsent() === "granted";
      track("native_upgrade_handoff", { platform: "ios" });
      const url = new URL("https://campable.co/pricing");
      url.searchParams.set("utm_source", "ios_app");
      url.searchParams.set("utm_medium", "native_handoff");
      url.searchParams.set("analytics", allowed ? "on" : "off");
      await Browser.open({ url: url.toString() });
      return;
    }
    // upgrade_clicked fires *before* this await, so it counts intent, not
    // checkout entries: a 503 (billing unconfigured) or 502 (Stripe down)
    // inflated it with failures. These two split that.
    try {
      const url = await startCheckout();
      track("checkout_session_created", {});
      window.location.href = url;
    } catch (err) {
      track("checkout_failed", {
        reason: err instanceof Error ? err.message.slice(0, 80) : "unknown",
      });
      throw err;
    }
  }, []);

  const handleOpenPortal = useCallback(async () => {
    const url = await openBillingPortal();
    // Managing an existing subscription (cancel/update) is not a purchase, so
    // opening the authenticated Stripe portal in the system browser is fine.
    if (Capacitor.isNativePlatform()) {
      await Browser.open({ url });
      return;
    }
    window.location.href = url;
  }, []);

  // watchLimit: `??` would coerce null (Pro unlimited) to the fallback,
  // turning Pro users into free-tier UI. Branch on status presence instead.
  const value: BillingContextValue = {
    status,
    loading,
    failed,
    isPro: status?.is_pro ?? false,
    // Unknown after a failed load: no "N of 3" a Pro user doesn't have.
    watchLimit: status ? status.watch_limit : failed ? null : 3,
    refresh,
    startCheckout: handleStartCheckout,
    openPortal: handleOpenPortal,
  };

  // The callbacks read userIdRef when called, never during render.
  // eslint-disable-next-line react-hooks/refs
  return createElement(BillingContext.Provider, { value }, children);
}

export function useBilling(): BillingContextValue {
  const ctx = useContext(BillingContext);
  if (!ctx) {
    throw new Error("useBilling must be used within BillingProvider");
  }
  return ctx;
}
