import { useEffect } from "react";
import {
  isNativePush,
  nativePermission,
  nativeRegistration,
  registerNativePush,
} from "../lib/nativePush";

/** In the iOS app, (re-)register this phone whenever someone signs in with
 * notifications already allowed. That moves a shared phone to the account
 * now using it, and picks up a token iOS rotated. Also registers on return
 * to the app if notifications were allowed meanwhile (iOS Settings) and
 * nothing has registered yet. */
export function useNativePushSync(userId: number | null | undefined): void {
  useEffect(() => {
    if (!userId || !isNativePush()) return;
    let cancelled = false;
    const sync = (onlyIfIdle: boolean) => {
      nativePermission()
        .then((p) => {
          if (p !== "granted" || cancelled) return;
          if (onlyIfIdle && nativeRegistration.get() !== "idle") return;
          return registerNativePush(onlyIfIdle ? "app_return" : "sign_in");
        })
        .catch(() => {
          // registerNativePush marked it failed; the UI offers Retry.
        });
    };
    const onReturn = () => {
      if (document.visibilityState === "visible") sync(true);
    };
    sync(false);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [userId]);
}
