import "../results/watchSheet.css";
import { useEffect, useRef, useState } from "react";
import { getConsent, onConsentChange, setConsent } from "../lib/analyticsConsent";
import { useModal } from "../hooks/useModal";

/** The iOS app's one-time analytics question (App Review 5.1.1(ii), item 14).
 * Nothing is sent before a yes. Both answers are the same size and weight,
 * and there's no way around the question but to answer it: a dismissal
 * would leave the choice unrecorded. Shown until a choice exists on this
 * device, which an account's saved choice also sets on sign-in. */
export function AnalyticsConsentPrompt() {
  const [pending, setPending] = useState(() => getConsent() === "pending");
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => onConsentChange(() => setPending(false)), []);
  // No onClose: the question has to be answered, so Escape doesn't dismiss.
  useModal(panel, { active: pending });

  if (!pending) return null;

  return (
    <div className="rv2-watch-backdrop">
      <div className="rv2-watch" role="dialog" aria-modal="true" ref={panel}
        aria-labelledby="consent-title" aria-describedby="consent-body">
        <div className="rv2-watch-head">
          <div className="rv2-watch-heading">
            <h2 id="consent-title" className="rv2-watch-title" tabIndex={-1} data-autofocus>
              Share usage analytics?
            </h2>
          </div>
        </div>
        <div className="rv2-watch-body">
          <p id="consent-body" className="rv2-watch-muted">
            Campable can send which screens you use and when something goes
            wrong, so we can fix what's broken. It never includes your email,
            the places you type, or a recording of your screen. Pro features
            work the same either way. You can change this in Account.
          </p>
          <div className="consent-actions">
            <button type="button" className="rv2-watch-secondary"
              onClick={() => setConsent(false, "consent_prompt")}>
              Don't Allow
            </button>
            <button type="button" className="rv2-watch-secondary"
              onClick={() => setConsent(true, "consent_prompt")}>
              Allow
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
