import { createClient } from "@supabase/supabase-js";
import { Capacitor } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";
import { KeychainAccess, SecureStorage } from "@aparajita/capacitor-secure-storage";
import { migratingStorage, type KeyValueStore } from "./authStorage";

const supabaseUrl =
  import.meta.env.VITE_PUBLIC_SUPABASE_URL || "http://localhost:54321";
const supabaseAnonKey =
  import.meta.env.VITE_PUBLIC_SUPABASE_ANON_KEY || "placeholder";

// On native the Supabase session (including the refresh token) lives in the
// iOS Keychain: readable only after the first unlock since boot, never synced
// to iCloud and never restored to another device. localStorage is purged by
// WKWebView under storage pressure (silent sign-outs), and @capacitor/preferences
// is UserDefaults, a plain plist that lands in device backups. Builds before
// v1.49 kept the session in Preferences (and the earliest ones in localStorage),
// so the first read of each key moves it into the Keychain and deletes the old
// copy. Web keeps the default localStorage adapter: passing no options leaves
// web behavior byte-identical.
function nativeAuthStorage() {
  // Every Keychain call waits for the access class to be set, so no item is
  // ever written with the plugin's default (whenUnlocked, which migrates in
  // backups). Synchronization is off by default.
  const ready = SecureStorage.setDefaultKeychainAccess(
    KeychainAccess.afterFirstUnlockThisDeviceOnly,
  );
  const keychain: KeyValueStore = {
    getItem: async (key) => {
      await ready;
      return SecureStorage.getItem(key);
    },
    setItem: async (key, value) => {
      await ready;
      await SecureStorage.setItem(key, value);
    },
    removeItem: async (key) => {
      await ready;
      await SecureStorage.removeItem(key);
    },
  };
  const preferences: KeyValueStore = {
    getItem: async (key) => (await Preferences.get({ key })).value,
    setItem: (key, value) => Preferences.set({ key, value }),
    removeItem: (key) => Preferences.remove({ key }),
  };
  return migratingStorage(keychain, [preferences, window.localStorage]);
}

export const supabase = createClient(
  supabaseUrl,
  supabaseAnonKey,
  Capacitor.isNativePlatform()
    ? {
        auth: {
          storage: nativeAuthStorage(),
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false,
        },
      }
    : undefined,
);
