import { describe, test, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("../hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: 1, email: "test@example.com", display_name: "Tester" },
  }),
}));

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

    await waitFor(() => {
      expect(screen.getByText("No active watches.")).toBeInTheDocument();
    });
  });

  test("renders watch items with name and dates", async () => {
    vi.mocked(getWatches).mockResolvedValue([MOCK_WATCH]);
    render(<WatchPanel open={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText("Ohanapecosh")).toBeInTheDocument();
      expect(screen.getByText(/2026-06-01 → 2026-06-30/)).toBeInTheDocument();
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

    await waitFor(() => {
      expect(vi.mocked(deleteWatch)).toHaveBeenCalledWith(1);
    });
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

  test("shows error state", async () => {
    vi.mocked(getWatches).mockRejectedValue(new Error("Network error"));
    render(<WatchPanel open={true} onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText("Network error")).toBeInTheDocument();
    });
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
