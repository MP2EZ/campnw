// Offline handling (item 19). Campers often have no signal: a request that
// never reached the server says so in plain words, and screens that failed
// load again when the connection returns or the person taps Retry.
// Availability is never cached as current: a retry fetches it again.

export const OFFLINE_MESSAGE = "No connection. Check your signal and try again.";

/** An HTTP error response, with its status. */
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

// fetch()'s TypeError when the request didn't reach the server: "Load
// failed" (WebKit), "Failed to fetch" (Chromium), "NetworkError..." (Firefox).
const FETCH_FAILED = /load failed|failed to fetch|networkerror|network request failed|network connection was lost/i;

/** True when the request didn't reach the server. Not any TypeError: a bug
 * must not read as "No connection". */
export function isNetworkError(e: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  return e instanceof TypeError && FETCH_FAILED.test(e.message);
}

export function friendlyError(e: unknown, fallback: string): string {
  if (isNetworkError(e)) return OFFLINE_MESSAGE;
  return e instanceof Error && e.message ? e.message : fallback;
}

const RETRY_EVENT = "campable:retry";

/** The offline banner's Retry button. */
export function requestRetry() {
  window.dispatchEvent(new Event(RETRY_EVENT));
}

/** Runs `cb` when the connection comes back, the person taps Retry, or the
 * app comes back to the foreground. navigator.onLine stays true on weak
 * signal or Wi-Fi without internet, and a deploy's 5xx sends no event, so
 * returning to the app is the other moment worth trying again. */
export function onReconnect(cb: () => void): () => void {
  const onVisible = () => {
    if (document.visibilityState === "visible") cb();
  };
  window.addEventListener("online", cb);
  window.addEventListener(RETRY_EVENT, cb);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener(RETRY_EVENT, cb);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
