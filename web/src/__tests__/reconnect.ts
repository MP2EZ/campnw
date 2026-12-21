import { act, waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";

/** Call before render. The returned function brings the connection back once
 * the page is listening for it. onReconnect attaches in an effect that can run
 * after the failed state is already on screen, so an "online" event sent as
 * soon as the error shows is sometimes heard by nobody (DEBUG-58). */
export function trackReconnect(): () => Promise<void> {
  const add = vi.spyOn(window, "addEventListener");
  return async () => {
    try {
      await waitFor(() =>
        expect(add).toHaveBeenCalledWith("online", expect.any(Function)),
      );
    } finally {
      add.mockRestore();
    }
    act(() => { window.dispatchEvent(new Event("online")); });
  };
}
