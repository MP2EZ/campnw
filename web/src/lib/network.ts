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

/** True when the request didn't reach the server. fetch() rejects with a
 * TypeError for that ("Load failed" in the iOS WebView). */
export function isNetworkError(e: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  return e instanceof TypeError;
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

/** Runs `cb` when the connection comes back or the person taps Retry. */
export function onReconnect(cb: () => void): () => void {
  window.addEventListener("online", cb);
  window.addEventListener(RETRY_EVENT, cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener(RETRY_EVENT, cb);
  };
}
