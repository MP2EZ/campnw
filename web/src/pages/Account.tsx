import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Capacitor } from "@capacitor/core";
import { useAuth } from "../hooks/useAuth";
import { useBilling } from "../hooks/useBilling";
import { useAnalyticsConsent } from "../hooks/useAnalyticsConsent";
import { deleteAccount, exportData } from "../api";
import { requestSignIn } from "../lib/signIn";
import { openAppSettings } from "../lib/nativePush";
import { DeletePlanWarning } from "../components/DeletePlanWarning";
import { PreferencesForm } from "../components/UserMenu";
import { IconCheck } from "../icons";
import { shareTextFile } from "../lib/shareFile";
import type { ThemePref } from "../lib/theme";

const THEMES: { value: ThemePref; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** The iOS app's Account tab (FEAT-17): what the web keeps in the header's
 * account menu, theme toggle and footer, as a grouped list. */
export default function Account({
  themePref,
  onThemeChange,
}: {
  themePref: ThemePref;
  onThemeChange: (pref: ThemePref) => void;
}) {
  const { user, logout, updateProfile } = useAuth();
  const { isPro, status, failed: billingFailed, openPortal, startCheckout } = useBilling();
  const native = Capacitor.isNativePlatform();
  const [editingPrefs, setEditingPrefs] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The page swaps for the delete confirmation and back: focus its heading
  // so VoiceOver reads where it is (item 21).
  const headingRef = useRef<HTMLHeadingElement>(null);
  const deleteRowRef = useRef<HTMLButtonElement>(null);
  const swapped = useRef(false);
  useEffect(() => {
    if (!swapped.current) return;
    // Into the confirmation: its heading. Back: the row that opened it.
    (confirmDelete ? headingRef : deleteRowRef).current?.focus();
  }, [confirmDelete]);
  const [billingPending, setBillingPending] = useState(false);
  const [billingError, setBillingError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [analyticsOn, setAnalytics] = useAnalyticsConsent("account");

  const runBilling = async (action: () => Promise<void>, fallback: string) => {
    setBillingPending(true);
    setBillingError(null);
    try {
      await action();
    } catch (e) {
      setBillingError(e instanceof Error ? e.message : fallback);
    } finally {
      setBillingPending(false);
    }
  };

  // A blob download does nothing in the iOS WebView, so the app hands the
  // file to the share sheet instead (Save to Files, AirDrop, Mail).
  const handleExport = async () => {
    setExporting(true);
    setExportError(null);
    try {
      const json = JSON.stringify(await exportData(), null, 2);
      if (native) {
        await shareTextFile("campable-data.json", json);
      } else {
        const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = "campable-data.json";
        a.click();
        URL.revokeObjectURL(url);
      }
    } catch {
      setExportError("Couldn't export your data. Try again.");
    } finally {
      setExporting(false);
    }
  };

  const handleDelete = async () => {
    setDeleteError(null);
    try {
      await deleteAccount();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Couldn't delete your account.");
      return;
    }
    setConfirmDelete(false);
    await logout();
  };

  if (user && confirmDelete) {
    return (
      <div className="account-page">
        <h1 tabIndex={-1} ref={headingRef}>Delete account</h1>
        <p className="account-note">
          Delete your account and all its data? This can't be undone.
          <DeletePlanWarning />
        </p>
        {deleteError && <p className="auth-error" role="alert">{deleteError}</p>}
        <div className="account-group">
          <button type="button" className="account-row danger" onClick={handleDelete}>
            Delete my account permanently
          </button>
          <button type="button" className="account-row" onClick={() => setConfirmDelete(false)}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="account-page">
      <h1 tabIndex={-1}>Account</h1>

      {user ? (
        <div className="account-profile">
          <strong>{user.display_name || user.email.split("@")[0]}</strong>
          <span>{user.email}</span>
        </div>
      ) : (
        <div className="account-group">
          <button type="button" className="account-row account-row--primary" onClick={() => requestSignIn("account_tab")}>
            Sign in or create an account
          </button>
        </div>
      )}

      <h2 className="account-group-title">Settings</h2>
      <div className="account-group">
        {user && !editingPrefs && (
          <button type="button" className="account-row" onClick={() => setEditingPrefs(true)}>
            Preferences
          </button>
        )}
        {user && editingPrefs && (
          <div className="account-row account-row--form">
            <PreferencesForm
              user={user}
              onSave={async (updates) => {
                await updateProfile(updates);
                setEditingPrefs(false);
              }}
              onCancel={() => setEditingPrefs(false)}
            />
          </div>
        )}
        {native && (
          <button type="button" className="account-row" onClick={openAppSettings}>
            Notifications
            <span className="account-row-detail">iOS Settings</span>
          </button>
        )}
        {analyticsOn !== null && (
          <label className="account-row prefs-toggle">
            <span>
              Share usage analytics
              <span className="account-row-detail">Screens used and errors. Never your places.</span>
            </span>
            <input type="checkbox" role="switch" checked={analyticsOn}
              onChange={(e) => setAnalytics(e.target.checked)} />
            <span className="toggle-track" aria-hidden="true" />
          </label>
        )}
      </div>

      <h2 className="account-group-title" id="appearance-title">Appearance</h2>
      <div className="account-group" role="radiogroup" aria-labelledby="appearance-title">
        {THEMES.map(({ value, label }) => (
          <label key={value} className="account-row account-choice">
            <input type="radio" name="theme" value={value} className="sr-only"
              checked={themePref === value} onChange={() => onThemeChange(value)} />
            <span>
              {label}
              {value === "system" && (
                <span className="account-row-detail">Matches your {native ? "iPhone" : "device"}</span>
              )}
            </span>
            {themePref === value && <IconCheck className="icon account-choice-check" />}
          </label>
        ))}
      </div>

      {user && (
        <>
          <h2 className="account-group-title">Plan</h2>
          <div className="account-group">
            <div className="account-row account-row--static">
              {/* Never "Free" for a plan we don't know (items 19, 65). */}
              {!status
                ? billingFailed ? "Couldn't load your plan" : "Loading…"
                : isPro ? "Pro" : "Free"}
              {isPro && status?.subscription_expires_at && (
                <span className="account-row-detail">
                  until {new Date(status.subscription_expires_at).toLocaleDateString()}
                </span>
              )}
            </div>
            {isPro ? (
              <button type="button" className="account-row" disabled={billingPending}
                onClick={() => runBilling(openPortal, "Portal unavailable")}>
                {billingPending ? "Opening…" : "Manage subscription"}
              </button>
            ) : status?.configured ? (
              <button type="button" className="account-row" disabled={billingPending}
                onClick={() => runBilling(startCheckout, "Checkout unavailable")}>
                {billingPending ? "Opening…" : "Upgrade to Pro"}
              </button>
            ) : null}
          </div>
          {billingError && <p className="auth-error" role="alert">{billingError}</p>}
        </>
      )}

      <h2 className="account-group-title">About</h2>
      <div className="account-group">
        <Link to="/about" className="account-row">About Campable</Link>
        <Link to="/privacy" className="account-row">Privacy</Link>
        <Link to="/terms" className="account-row">Terms</Link>
        <a href="mailto:hello@campable.co" className="account-row">Contact</a>
      </div>

      {user && (
        <>
          <div className="account-group">
            <button type="button" className="account-row" onClick={handleExport} disabled={exporting}>
              {exporting ? "Preparing…" : "Export data"}
            </button>
            <button type="button" className="account-row" onClick={() => logout()}>Sign out</button>
          </div>
          {exportError && <p className="auth-error" role="alert">{exportError}</p>}
          <div className="account-group">
            <button type="button" className="account-row danger" ref={deleteRowRef}
              onClick={() => { swapped.current = true; setConfirmDelete(true); }}>
              Delete account…
            </button>
          </div>
        </>
      )}

      <p className="account-version">Campable {__APP_VERSION__}</p>
    </div>
  );
}
