import { describe, test, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { OfflineBanner } from "../components/OfflineBanner";
import { onReconnect } from "../lib/network";

describe("OfflineBanner (item 19)", () => {
  afterEach(() => vi.restoreAllMocks());

  test("hidden online; shown offline; Retry asks screens to load again", () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    render(<OfflineBanner />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    online.mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event("offline")); });
    expect(screen.getByRole("status")).toHaveTextContent(/you're offline/i);

    const heard = vi.fn();
    const off = onReconnect(heard);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(heard).toHaveBeenCalledTimes(1);
    off();

    online.mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event("online")); });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
