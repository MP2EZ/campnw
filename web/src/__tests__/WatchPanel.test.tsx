import { describe, test, expect, beforeEach, vi } from "vitest";
import { render as rtlRender, screen, fireEvent, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";

const auth = vi.hoisted(() => ({
  user: { id: 1, email: "test@example.com", display_name: "Tester" } as null | Record<string, unknown>,
}));
vi.mock("../hooks/useAuth", () => ({ useAuth: () => ({ user: auth.user }) }));
const signIn = vi.hoisted(() => ({ requestSignIn: vi.fn() }));
vi.mock("../lib/signIn", () => signIn);

vi.mock("../hooks/useBilling", () => ({
  useBilling: () => ({
    isPro: false,
    watchLimit: 3,
    status: { configured: false },
    startCheckout: vi.fn(),
  }),
}));

const push = vi.hoisted(() => ({
  state: { permission: "default", subscribed: false, native: false, alerts: "ask", subscribe: vi.fn() },
}));
vi.mock("../hooks/usePushNotifications", () => ({ usePushNotifications: () => push.state }));
vi.mock("../lib/nativePush", () => ({ openAppSettings: vi.fn() }));

vi.mock("../components/PollDashboard", () => ({
  PollDashboard: () => <div data-testid="poll-dashboard" />,
}));

vi.mock("../components/ShareButton", () => ({
  ShareButton: () => <button>Share</button>,
}));

vi.mock("../components/UpgradeModal", () => ({
  UpgradeModal: ({ open }: { open: boolean }) =>
    open ? <div data-testid="upgrade-modal" /> : null,
}));

vi.mock("../api", () => ({
  getWatches: vi.fn().mockResolvedValue([]),
  deleteWatch: vi.fn().mockResolvedValue(undefined),
  toggleWatch: vi.fn().mockResolvedValue({ enabled: false }),
  track: vi.fn(),
  WatchLimitError: class WatchLimitError extends Error {
    limit: number;
    current: number;
    upgradeUrl: string;
    constructor(d: { limit: number; current: number; upgrade_url: string }) {
      super("watch_limit_reached");
      this.name = "WatchLimitError";
      this.limit = d.limit;
      this.current = d.current;
      this.upgradeUrl = d.upgrade_url;
    }
  },
}));

import { WatchPanel } from "../components/WatchPanel";
import WatchlistPage from "../pages/WatchlistPage";

// The list links out (Find a campground, Upgrade), so it needs a router.
const render = (ui: ReactElement) => {
  const r = rtlRender(ui, { wrapper: MemoryRouter });
  return { ...r, rerender: (next: ReactElement) => r.rerender(next) };
};
import { getWatches, deleteWatch, toggleWatch } from "../api";
import type { WatchData } from "../api";

const MOCK_WATCH: WatchData = {
  id: 1,
  facility_id: "232465",
  name: "Ohanapecosh",
  start_date: "2026-06-01",
  end_date: "2026-06-30",
  min_nights: 2,
  days_of_week: [4, 5, 6],
  notify_topic: "",
  enabled: true,
  created_at: "2026-03-22T10:00:00Z",
};

const TEMPLATE_WATCH: WatchData = {
  ...MOCK_WATCH,
  id: 2,
  name: "WA Lakeside",
  watch_type: "template",
};

describe("WatchPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.user = { id: 1, email: "test@example.com", display_name: "Tester" };
    push.state = { permission: "default", subscribed: false, native: false, alerts: "ask", subscribe: vi.fn() };
  });

  test("iOS app, alerts couldn't be set up: says so with Retry", async () => {
    push.state = { ...push.state, native: true, permission: "granted", alerts: "failed" };
    vi.mocked(getWatches).mockResolvedValue([MOCK_WATCH]);
    render(<WatchPanel open={true} onClose={vi.fn()} />);
    expect(await screen.findByText(/Couldn't set up alerts on this phone/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(push.state.subscribe).toHaveBeenCalled();
  });

  test("iOS app, alerts on: no reach row", async () => {
    push.state = { ...push.state, native: true, permission: "granted", subscribed: true, alerts: "on" };
    vi.mocked(getWatches).mockResolvedValue([MOCK_WATCH]);
    render(<WatchPanel open={true} onClose={vi.fn()} />);
    expect(await screen.findByText("Ohanapecosh")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    expect(screen.queryByText(/can't reach this phone/)).not.toBeInTheDocument();
  });

  test("returns null when closed", () => {
    const { container } = render(<WatchPanel open={false} onClose={vi.fn()} />);
    expect(container.innerHTML).toBe("");
  });

  test("renders dialog with title when open", async () => {
    vi.mocked(getWatches).mockResolvedValue([]);
    render(<WatchPanel open={true} onClose={vi.fn()} />);

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Watchlist")).toBeInTheDocument();
  });

  test("shows empty state when no watches", async () => {
    vi.mocked(getWatches).mockResolvedValue([]);
    render(<WatchPanel open={true} onClose={vi.fn()} />);

    expect(await screen.findByText("No watches yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Find a campground" })).toHaveAttribute("href", "/");
  });

  test("a failed load says so and never claims there are no watches", async () => {
    vi.mocked(getWatches).mockRejectedValueOnce(new Error("Network error")).mockResolvedValueOnce([MOCK_WATCH]);
    render(<WatchPanel open={true} onClose={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load your watchlist.");
    expect(screen.queryByText("No watches yet")).not.toBeInTheDocument();
    expect(screen.queryByText(/watches used/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Ohanapecosh")).toBeInTheDocument();
  });

  test("the limit reads as words, outside the heading", async () => {
    vi.mocked(getWatches).mockResolvedValue([MOCK_WATCH]);
    render(<WatchPanel open={true} onClose={vi.fn()} />);
    // Not "0 of 3" while the list is still loading.
    expect(screen.queryByText(/watches used/)).not.toBeInTheDocument();
    expect(await screen.findByText("1 of 3 watches used")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Watchlist$/);
  });

  test("at the limit it offers Pro", async () => {
    vi.mocked(getWatches).mockResolvedValue([MOCK_WATCH, { ...MOCK_WATCH, id: 5 }, { ...MOCK_WATCH, id: 6 }]);
    render(<WatchPanel open={true} onClose={vi.fn()} />);
    expect(await screen.findByRole("link", { name: "Upgrade to Pro" })).toHaveAttribute("href", "/pricing");
  });

  test("renders watch items with name and dates", async () => {
    vi.mocked(getWatches).mockResolvedValue([MOCK_WATCH]);
    render(<WatchPanel open={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText("Ohanapecosh")).toBeInTheDocument();
      expect(screen.getByText("Jun 1 – 30 · 2+ nights")).toBeInTheDocument();
    });
  });

  test("renders days of week for watch", async () => {
    vi.mocked(getWatches).mockResolvedValue([MOCK_WATCH]);
    render(<WatchPanel open={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText("Fri, Sat, Sun")).toBeInTheDocument();
    });
  });

  test("shows template badge for template watches", async () => {
    vi.mocked(getWatches).mockResolvedValue([TEMPLATE_WATCH]);
    render(<WatchPanel open={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText("Search pattern")).toBeInTheDocument();
    });
  });

  test("shows a release reminder with the day booking opens", async () => {
    vi.mocked(getWatches).mockResolvedValue([{
      ...MOCK_WATCH, id: 3, name: "Kachess", watch_type: "release", releases_on: "2026-12-18",
    }]);
    render(<WatchPanel open={true} onClose={vi.fn()} />);

    expect(await screen.findByText("Reminder")).toBeInTheDocument();
    expect(screen.getByText("Booking opens Fri, Dec 18 · push at 6:55 am PT")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pause reminder for Kachess" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete reminder for Kachess" })).toBeInTheDocument();
  });

  test("delete button removes watch", async () => {
    vi.mocked(getWatches).mockResolvedValue([MOCK_WATCH]);
    render(<WatchPanel open={true} onClose={vi.fn()} />);

    await waitFor(() => screen.getByText("Ohanapecosh"));

    fireEvent.click(screen.getByLabelText("Delete watch for Ohanapecosh"));
    expect(vi.mocked(deleteWatch)).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(vi.mocked(deleteWatch)).toHaveBeenCalledWith(1);
      expect(screen.queryByText("Ohanapecosh")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Deleted watch for Ohanapecosh")).toBeInTheDocument();
  });

  test("cancelling a delete keeps the watch", async () => {
    vi.mocked(getWatches).mockResolvedValue([MOCK_WATCH]);
    render(<WatchPanel open={true} onClose={vi.fn()} />);
    await screen.findByText("Ohanapecosh");
    fireEvent.click(screen.getByLabelText("Delete watch for Ohanapecosh"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByLabelText("Delete watch for Ohanapecosh")).toBeInTheDocument();
    expect(vi.mocked(deleteWatch)).not.toHaveBeenCalled();
  });

  test("a failed delete keeps the watch and says so", async () => {
    vi.mocked(getWatches).mockResolvedValue([MOCK_WATCH]);
    vi.mocked(deleteWatch).mockRejectedValueOnce(new Error("500"));
    render(<WatchPanel open={true} onClose={vi.fn()} />);
    await screen.findByText("Ohanapecosh");
    fireEvent.click(screen.getByLabelText("Delete watch for Ohanapecosh"));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't delete. Try again.");
    expect(screen.getByText("Ohanapecosh")).toBeInTheDocument();
  });

  test("a failed pause leaves the watch running and says so", async () => {
    vi.mocked(getWatches).mockResolvedValue([MOCK_WATCH]);
    vi.mocked(toggleWatch).mockRejectedValueOnce(new Error("500"));
    render(<WatchPanel open={true} onClose={vi.fn()} />);
    await screen.findByText("Ohanapecosh");
    fireEvent.click(screen.getByLabelText("Pause watch for Ohanapecosh"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't pause. Try again.");
    expect(screen.queryByText("Paused")).not.toBeInTheDocument();
  });

  test("signed out with watches: offers sign-in, no Share", async () => {
    auth.user = null;
    vi.mocked(getWatches).mockResolvedValue([MOCK_WATCH]);
    render(<WatchPanel open={true} onClose={vi.fn()} />);
    await screen.findByText("Ohanapecosh");
    expect(screen.queryByRole("button", { name: "Share" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(signIn.requestSignIn).toHaveBeenCalledWith("watchlist_tab");
  });

  test("toggle button pauses watch", async () => {
    vi.mocked(getWatches).mockResolvedValue([MOCK_WATCH]);
    vi.mocked(toggleWatch).mockResolvedValue({ enabled: false });
    render(<WatchPanel open={true} onClose={vi.fn()} />);

    await waitFor(() => screen.getByText("Ohanapecosh"));

    fireEvent.click(screen.getByLabelText("Pause watch for Ohanapecosh"));

    await waitFor(() => {
      expect(vi.mocked(toggleWatch)).toHaveBeenCalledWith(1);
      expect(screen.getByText("Paused")).toBeInTheDocument();
    });
  });

  test("Escape key calls onClose", async () => {
    vi.mocked(getWatches).mockResolvedValue([]);
    const onClose = vi.fn();
    render(<WatchPanel open={true} onClose={onClose} />);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  test("close button calls onClose", async () => {
    vi.mocked(getWatches).mockResolvedValue([]);
    const onClose = vi.fn();
    render(<WatchPanel open={true} onClose={onClose} />);

    fireEvent.click(screen.getByLabelText("Close watchlist"));
    expect(onClose).toHaveBeenCalled();
  });

  test("renders PollDashboard for authenticated users", async () => {
    vi.mocked(getWatches).mockResolvedValue([]);
    render(<WatchPanel open={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByTestId("poll-dashboard")).toBeInTheDocument();
    });
  });

  test("moves focus in on open and returns it to the opener on close", async () => {
    vi.mocked(getWatches).mockResolvedValue([]);
    const ui = (open: boolean) => (
      <>
        <button>Open watchlist</button>
        <WatchPanel open={open} onClose={vi.fn()} />
      </>
    );
    const { rerender } = render(ui(false));
    const opener = screen.getByRole("button", { name: "Open watchlist" });
    opener.focus();

    rerender(ui(true));
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);

    rerender(ui(false));
    expect(opener).toHaveFocus();
  });
});

describe("WatchlistPage (iOS Watchlist tab)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.user = { id: 1, email: "test@example.com", display_name: "Tester" };
    push.state = { permission: "default", subscribed: false, native: true, alerts: "ask", subscribe: vi.fn() };
  });

  test("a page with an h1 and each watch as an h2, not a dialog", async () => {
    vi.mocked(getWatches).mockResolvedValue([MOCK_WATCH]);
    render(<WatchlistPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Watchlist" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { level: 2, name: "Ohanapecosh" })).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Close watchlist")).not.toBeInTheDocument();
  });

  test("keeps the alerts prompt: never says alerts are on when they aren't", async () => {
    push.state = { ...push.state, alerts: "off" };
    vi.mocked(getWatches).mockResolvedValue([MOCK_WATCH]);
    render(<WatchlistPage />);
    expect(await screen.findByText(/can't reach this phone. Notifications are off/)).toBeInTheDocument();
  });

  test("alerts on: no prompt", async () => {
    push.state = { ...push.state, alerts: "on", subscribed: true, permission: "granted" };
    vi.mocked(getWatches).mockResolvedValue([MOCK_WATCH]);
    render(<WatchlistPage />);
    await screen.findByText("Ohanapecosh");
    expect(screen.queryByText(/can't reach this phone/)).not.toBeInTheDocument();
  });
});
