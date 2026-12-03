import { describe, test, expect, vi, afterEach } from "vitest";
import {
  ApiError,
  friendlyError,
  isNetworkError,
  OFFLINE_MESSAGE,
  onReconnect,
  requestRetry,
} from "../lib/network";

describe("network (item 19)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("a fetch that never reached the server is a network error", () => {
    expect(isNetworkError(new TypeError("Load failed"))).toBe(true);
    expect(isNetworkError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isNetworkError(new ApiError(500, "boom"))).toBe(false);
    expect(isNetworkError(new Error("Request failed: 404"))).toBe(false);
    // A bug isn't "No connection".
    expect(isNetworkError(new TypeError("undefined is not an object"))).toBe(false);
  });

  test("offline device: any failure reads as offline", () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    expect(isNetworkError(new ApiError(500, "x"))).toBe(true);
  });

  test("friendly copy instead of the WebView's raw text", () => {
    expect(friendlyError(new TypeError("Load failed"), "Couldn't search.")).toBe(OFFLINE_MESSAGE);
    expect(friendlyError(new ApiError(429, "Too many searches today"), "x")).toBe(
      "Too many searches today",
    );
    expect(friendlyError("weird", "Couldn't search.")).toBe("Couldn't search.");
  });

  test("ApiError keeps the status", () => {
    const e = new ApiError(404, "Trip not found");
    expect(e.status).toBe(404);
    expect(e.message).toBe("Trip not found");
    expect(e).toBeInstanceOf(Error);
  });

  test("reconnect listeners hear the browser's online event and Retry", () => {
    const cb = vi.fn();
    const off = onReconnect(cb);
    window.dispatchEvent(new Event("online"));
    requestRetry();
    expect(cb).toHaveBeenCalledTimes(2);
    // Back in the foreground (weak signal never fires "online").
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(cb).toHaveBeenCalledTimes(3);
    off();
    requestRetry();
    expect(cb).toHaveBeenCalledTimes(3);
  });
});
