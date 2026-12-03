/** Shown when a free user hits an entitlement gate or clicks "Upgrade to Pro". */

import { useEffect, useRef, useState } from "react";
import { useAuth } from "../hooks/useAuth";
import { useBilling } from "../hooks/useBilling";
import { track } from "../api";
import { useModal } from "../hooks/useModal";

type Reason = "watch_limit" | "planner_limit" | "voluntary";

interface UpgradeModalProps {
  open: boolean;
  onClose: () => void;
  /** What triggered the modal — drives the headline + analytics. */
  reason?: Reason;
  /** Optional context for analytics (e.g., current watch count). */
  contextInfo?: Record<string, string | number>;
}

const HEADLINES: Record<Reason, { title: string; body: string }> = {
  watch_limit: {
    title: "Upgrade for unlimited watches",
    body:
      "Free accounts can track 3 campgrounds at a time. Pro removes the cap so you can watch every place you care about.",
  },
  planner_limit: {
    title: "Upgrade for more trip planner sessions",
    body:
      "Free accounts get 3 trip planner sessions per month. Pro raises that to 20.",
  },
  voluntary: {
    title: "Upgrade to Campable Pro",
    body:
      "Unlimited watches, faster polling, more trip planning. $5/month — keeps the servers running and the project alive.",
  },
};

export function UpgradeModal({
  open,
  onClose,
  reason = "voluntary",
  contextInfo,
}: UpgradeModalProps) {
  const { user } = useAuth();
  const { startCheckout, status } = useBilling();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // Focus in, the page behind inert, Tab kept inside, Escape, and focus
  // back to the opener on close (item 21).
  useModal(panelRef, { onClose, active: open });

  useEffect(() => {
    if (open) {
      track("upgrade_modal_shown", { reason, ...contextInfo });
    }
    // contextInfo is intentionally not in deps — fire once per open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, reason]);

  if (!open) return null;

  const headline = HEADLINES[reason];
  const billingConfigured = status?.configured ?? false;
  const isLoggedIn = !!user;

  const handleUpgrade = async () => {
    setError(null);
    setSubmitting(true);
    track("upgrade_clicked", { reason, ...contextInfo });
    try {
      await startCheckout();
      // Redirect happens inside startCheckout → no further code runs
    } catch (err) {
      setError(err instanceof Error ? err.message : "Checkout unavailable");
      setSubmitting(false);
    }
  };

  return (
    <div className="watch-overlay" onClick={onClose}>
      <div
        className="watch-panel upgrade-modal"
        onClick={(e) => e.stopPropagation()}
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="upgrade-modal-title"
      >
        <div className="watch-panel-header">
          <h2 id="upgrade-modal-title" tabIndex={-1} data-autofocus>{headline.title}</h2>
          <button
            className="watch-close"
            onClick={onClose}
            aria-label="Close"
          >
            &times;
          </button>
        </div>

        <div className="upgrade-body">
          <p className="upgrade-tagline">{headline.body}</p>

          <ul className="upgrade-features">
            <li>Unlimited watches (vs 3 free)</li>
            <li>5-minute polling (vs 15 free)</li>
            <li>20 trip planner sessions/month (vs 3 free)</li>
            <li>Cancel anytime via portal</li>
          </ul>

          <div className="upgrade-price">
            <span className="upgrade-price-amount">$5</span>
            <span className="upgrade-price-period">/ month</span>
          </div>

          {error && (
            <p className="auth-error" role="alert">{error}</p>
          )}

          {!isLoggedIn ? (
            <p className="upgrade-prompt-signin">
              Sign in first, then upgrade from your account menu.
            </p>
          ) : !billingConfigured ? (
            <p className="upgrade-prompt-signin" role="status">
              Pro upgrades aren&rsquo;t live yet. Check back soon.
            </p>
          ) : (
            <button
              type="button"
              className="btn-primary upgrade-cta"
              onClick={handleUpgrade}
              disabled={submitting}
            >
              {submitting ? "Opening Stripe…" : "Upgrade to Pro"}
            </button>
          )}

          <p className="upgrade-fine-print">
            Payments handled by Stripe. Cards are never stored on
            Campable&rsquo;s servers.
          </p>
        </div>
      </div>
    </div>
  );
}
