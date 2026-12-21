import { createContext, useContext, useCallback, useEffect, useState, useRef } from "react";
import type { ReactNode } from "react";
import { createElement } from "react";
import { Capacitor } from "@capacitor/core";
import { supabase } from "../lib/supabase";
import { unregisterPushDevice } from "./usePushNotifications";
import { getMe, updateProfile, track, getPosthog, type UserData } from "../api";
import {
  clearUnsyncedConsent,
  markConsentSaved,
  onConsentChange,
  reconcileConsent,
  resetAnalyticsKeepingConsent,
} from "../lib/analyticsConsent";
import { onReconnect } from "../lib/network";

interface AuthContextValue {
  user: UserData | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  signup: (
    email: string,
    password: string,
    displayName?: string,
  ) => Promise<{ needsConfirmation: boolean }>;
  resendConfirmation: (email: string) => Promise<void>;
  logout: () => Promise<void>;
  updateProfile: (updates: Partial<Omit<UserData, "id" | "email">>) => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const EMAIL_NOT_CONFIRMED =
  "Confirm your email first. The link is in the message we sent when you signed up.";

// The confirmation link opens in a browser. The iOS app's own origin is
// capacitor://localhost, which a browser can't open, so native sends people
// to the website. Both URLs must be in Supabase's Redirect URLs allow list.
function confirmRedirectUrl(): string {
  return Capacitor.isNativePlatform()
    ? "https://campable.co/"
    : `${window.location.origin}/`;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserData | null>(null);
  const [loading, setLoading] = useState(true);
  const initializedRef = useRef(false);

  const userRef = useRef<UserData | null>(null);
  useEffect(() => { userRef.current = user; }, [user]);

  // Must use the snippet-initialized instance (see getPosthog in api.ts) —
  // identify() on the npm module singleton is a silent no-op, which left every
  // event anonymous and un-stitched.
  const identifyUser = useCallback((u: UserData) => {
    const ph = getPosthog();
    // Not while opted out: identify() still sends the id with the flags
    // request (item 14). Saying yes later identifies then.
    if (!ph || ph.has_opted_out_capturing?.() !== false) return;
    // The id only: no name or email reaches PostHog.
    ph.identify(String(u.id));
  }, []);

  // The account keeps the analytics choice so the server can honour it
  // (item 14). Best effort: a failed save stays marked unsaved on this
  // device and is sent again on the next profile load.
  const saveConsent = useCallback(async (consent: "granted" | "denied" | "pending") => {
    const forUser = userRef.current?.id;
    try {
      const u = await updateProfile({ analytics_consent: consent });
      if (consent !== "pending") markConsentSaved(consent);
      // Signed out (or switched account) while the save was in flight.
      if (userRef.current?.id === forUser) setUser(u);
    } catch {
      // Offline, or the server failed.
    }
  }, []);

  const syncConsent = useCallback((u: UserData) => {
    const toSave = reconcileConsent(u.analytics_consent ?? "");
    if (toSave) void saveConsent(toSave);
  }, [saveConsent]);

  const profileFailedRef = useRef(false);
  // Bumped on sign-out: a profile load that started before it must not put
  // the user back on screen when it lands (item 19).
  const signOutGenRef = useRef(0);

  const refresh = useCallback(async () => {
    const gen = signOutGenRef.current;
    try {
      const u = await getMe();
      if (gen !== signOutGenRef.current) return;
      profileFailedRef.current = false;
      setUser(u);
      if (u) {
        syncConsent(u);
        identifyUser(u);
      }
    } catch {
      // A server error or no connection, not a sign-out: keep whoever is
      // signed in and load again when the connection returns (item 19).
      profileFailedRef.current = true;
    } finally {
      setLoading(false);
    }
  }, [identifyUser, syncConsent]);

  useEffect(() => onReconnect(() => {
    if (profileFailedRef.current) void refresh();
  }), [refresh]);

  // A choice made on this device goes to the account. Saying yes after
  // signing in also identifies now: identify() is skipped while opted out.
  useEffect(() => onConsentChange((consent, source) => {
    const u = userRef.current;
    if (!u) return;
    if (consent === "granted") identifyUser(u);
    if (source === "user" && consent !== u.analytics_consent) void saveConsent(consent);
  }), [identifyUser, saveConsent]);

  // Listen to Supabase auth state changes.
  //
  // supabase-js v2's INITIAL_SESSION event has known race-condition issues
  // with React effect registration — if the listener is registered after
  // the SDK finishes reading localStorage, the event fires before anyone is
  // listening and the persisted session is silently dropped. Symptoms:
  // returning users see "Loading…" forever (user state stays null) even
  // though localStorage has a valid session.
  //
  // Fix: read the persisted session explicitly via getSession() on mount.
  // Register the listener separately for future SIGNED_IN / SIGNED_OUT /
  // TOKEN_REFRESHED events. The `mounted` flag prevents setState after
  // unmount when these calls race with route changes.
  useEffect(() => {
    let mounted = true;

    const applySession = async (session: { access_token: string } | null) => {
      const gen = signOutGenRef.current;
      if (!mounted) return;
      if (session) {
        try {
          const u = await getMe();
          if (!mounted || gen !== signOutGenRef.current) return;
          profileFailedRef.current = false;
          setUser(u);
          if (u) {
            syncConsent(u);
            identifyUser(u);
          }
        } catch {
          // Every auth event lands here, the hourly token refresh included:
          // a deploy's 5xx, a 429 or a dropped connection must not look like
          // a sign-out (item 19). Kept user; retried on reconnect.
          profileFailedRef.current = true;
        }
      } else {
        setUser(null);
      }
      if (mounted) {
        setLoading(false);
        initializedRef.current = true;
      }
    };

    // Read any persisted session (writes happen synchronously from
    // localStorage; the Promise resolves on the microtask after the SDK
    // validates it).
    supabase.auth.getSession().then(({ data: { session } }) => {
      applySession(session);
    }).catch(() => {
      if (mounted) setLoading(false);
    });

    // Listen for state changes after initial load
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, session) => { applySession(session); }
    );

    // Failsafe: Supabase unreachable → unblock UI for anonymous browsing
    const timeout = setTimeout(() => {
      if (!initializedRef.current && mounted) setLoading(false);
    }, 500);

    return () => {
      mounted = false;
      subscription.unsubscribe();
      clearTimeout(timeout);
    };
  }, [identifyUser, syncConsent]);

  const handleLogin = useCallback(async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error?.code === "email_not_confirmed") throw new Error(EMAIL_NOT_CONFIRMED);
    if (error) throw new Error(error.message);
    track("login", { method: "password" });
    // onAuthStateChange fires → fetches profile and sets user
  }, []);

  // With "Confirm email" on, signUp returns no session, for a new address and
  // for one that's already registered alike, so the caller can't tell them
  // apart. With it off, a session comes back and onAuthStateChange signs in,
  // and a registered address gets 422 user_already_exists instead: that is
  // shown as the same "check your email" result, so signup never reveals
  // which emails have accounts (MAINT-59).
  const handleSignup = useCallback(
    async (email: string, password: string, displayName?: string) => {
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: { display_name: displayName || "" },
          emailRedirectTo: confirmRedirectUrl(),
        },
      });
      const alreadyRegistered = error?.code === "user_already_exists";
      if (error && !alreadyRegistered) throw new Error(error.message);
      const needsConfirmation = alreadyRegistered || !data.session;
      track("signup", {
        method: "password",
        has_display_name: displayName ? 1 : 0,
        needs_confirmation: needsConfirmation ? 1 : 0,
        already_registered: alreadyRegistered ? 1 : 0,
      });
      return { needsConfirmation };
    },
    []
  );

  const handleResendConfirmation = useCallback(async (email: string) => {
    const { error } = await supabase.auth.resend({
      type: "signup",
      email,
      options: { emailRedirectTo: confirmRedirectUrl() },
    });
    if (error) throw new Error(error.message);
    track("signup_confirmation_resent", {});
  }, []);

  const handleLogout = useCallback(async () => {
    signOutGenRef.current += 1;
    profileFailedRef.current = false;
    // A shared device must not keep this user's alerts or planner chat.
    await unregisterPushDevice();
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("campable-plan-")) localStorage.removeItem(key);
    }
    await supabase.auth.signOut();
    setUser(null);
    // Without a real reset the next person to sign in on this device is
    // merged into the previous user's profile. The device keeps its
    // analytics choice, which reset() alone would clear. A choice this
    // account hasn't saved yet isn't handed to the next one.
    clearUnsyncedConsent();
    resetAnalyticsKeepingConsent();
  }, []);

  const handleUpdateProfile = useCallback(
    async (updates: Partial<Omit<UserData, "id" | "email">>) => {
      const u = await updateProfile(updates);
      setUser(u);
    },
    []
  );

  return createElement(
    AuthContext.Provider,
    {
      value: {
        user,
        loading,
        login: handleLogin,
        signup: handleSignup,
        resendConfirmation: handleResendConfirmation,
        logout: handleLogout,
        updateProfile: handleUpdateProfile,
        refresh,
      },
    },
    children
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
