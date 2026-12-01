import { useState } from "react";
import { Link } from "react-router-dom";
import { Capacitor } from "@capacitor/core";
import { useAuth } from "../hooks/useAuth";
import { useBilling } from "../hooks/useBilling";
import { deleteAccount, exportData } from "../api";
import { requestSignIn } from "../lib/signIn";
import { openAppSettings } from "../lib/nativePush";
import { PreferencesForm } from "../components/UserMenu";

/** The iOS app's Account tab (FEAT-17): what the web keeps in the header's
 * account menu, theme toggle and footer, as a grouped list. */
export default function Account({
  darkMode,
  onToggleTheme,
}: {
  darkMode: boolean;
  onToggleTheme: () => void;
}) {
  const { user, logout, updateProfile } = useAuth();
  const { isPro, status, openPortal, startCheckout } = useBilling();
  const native = Capacitor.isNativePlatform();
  const [editingPrefs, setEditingPrefs] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [billingPending, setBillingPending] = useState(false);
  const [billingError, setBillingError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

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

  // A blob download does nothing in the iOS WebView, so export is web-only.
  const handleExport = async () => {
    const data = await exportData();
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "campable-data.json";
    a.click();
    URL.revokeObjectURL(url);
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
        <h1 tabIndex={-1}>Delete account</h1>
        <p className="account-note">
          Delete your account and all its data? This can't be undone.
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
        <label className="account-row prefs-toggle">
          <span>Dark mode</span>
          <input type="checkbox" checked={darkMode} onChange={onToggleTheme} />
          <span className="toggle-track" />
        </label>
      </div>

      {user && (
        <>
          <h2 className="account-group-title">Plan</h2>
          <div className="account-group">
            <div className="account-row account-row--static">
              {isPro ? "Pro" : "Free"}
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
            {!native && (
              <button type="button" className="account-row" onClick={handleExport}>Export data</button>
            )}
            <button type="button" className="account-row" onClick={() => logout()}>Sign out</button>
          </div>
          <div className="account-group">
            <button type="button" className="account-row danger" onClick={() => setConfirmDelete(true)}>
              Delete account…
            </button>
          </div>
        </>
      )}

      <p className="account-version">Campable {__APP_VERSION__}</p>
    </div>
  );
}
