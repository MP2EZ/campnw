import { describe, test, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const state = vi.hoisted(() => ({
  native: false,
  shareUrl: vi.fn(async () => true),
}));

vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => state.native } }));
vi.mock("../lib/shareFile", () => ({ shareUrl: state.shareUrl }));
vi.mock("../api", () => ({
  createShareLink: vi.fn(),
  track: vi.fn(),
}));

Object.assign(navigator, {
  clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
});

import { ShareButton } from "../components/ShareButton";
import { createShareLink } from "../api";

describe("ShareButton", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.native = false;
    vi.mocked(createShareLink).mockResolvedValue({ uuid: "abc-123-def", expires_at: "" });
  });

  test("renders Share button", () => {
    render(<ShareButton watchId={1} />);
    expect(screen.getByText("Share")).toBeInTheDocument();
  });

  test("web: creates the link and copies it", async () => {
    render(<ShareButton watchId={1} />);
    fireEvent.click(screen.getByText("Share"));

    await waitFor(() => {
      expect(vi.mocked(createShareLink)).toHaveBeenCalledWith({ watch_id: 1, trip_id: undefined });
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
        expect.stringContaining("/shared/abc-123-def"),
      );
      expect(screen.getByText("Link copied")).toBeInTheDocument();
    });
    expect(state.shareUrl).not.toHaveBeenCalled();
  });

  test("passes trip_id when provided", async () => {
    render(<ShareButton tripId={5} />);
    fireEvent.click(screen.getByText("Share"));
    await waitFor(() => {
      expect(vi.mocked(createShareLink)).toHaveBeenCalledWith({ watch_id: undefined, trip_id: 5 });
    });
  });

  test("app: opens the share sheet with the campable.co link", async () => {
    state.native = true;
    render(<ShareButton tripId={5} />);
    fireEvent.click(screen.getByText("Share"));
    await waitFor(() =>
      expect(state.shareUrl).toHaveBeenCalledWith("https://campable.co/shared/abc-123-def"));
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "Share" })).toBeEnabled());
  });

  test("a failed link says so and copies nothing", async () => {
    vi.mocked(createShareLink).mockRejectedValue(new Error("Sign in again to share."));
    render(<ShareButton watchId={1} />);
    fireEvent.click(screen.getByText("Share"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Sign in again to share.");
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    expect(screen.queryByText("Link copied")).not.toBeInTheDocument();
  });

  test("a clipboard failure says so", async () => {
    vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(new Error("denied"));
    render(<ShareButton watchId={1} />);
    fireEvent.click(screen.getByText("Share"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn't copy/i);
  });

  test("a dismissed share sheet isn't counted as a share", async () => {
    state.native = true;
    state.shareUrl.mockResolvedValueOnce(false);
    const { track } = await import("../api");
    render(<ShareButton tripId={5} />);
    fireEvent.click(screen.getByText("Share"));
    await waitFor(() => expect(state.shareUrl).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: "Share" })).toBeEnabled());
    expect(vi.mocked(track)).not.toHaveBeenCalled();
  });

  test("app: a share sheet that won't open says so", async () => {
    state.native = true;
    state.shareUrl.mockRejectedValueOnce(new Error("busy"));
    render(<ShareButton tripId={5} />);
    fireEvent.click(screen.getByText("Share"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn't open sharing/i);
  });

  test("Safari: the copy starts inside the tap, with the link to follow", async () => {
    // Safari only allows clipboard writes during the gesture; awaiting the
    // network first made every copy fail there.
    const write = vi.fn(async (items: { data: Record<string, Promise<Blob>> }[]) => {
      const blob = await items[0].data["text/plain"];
      expect(await blob.text()).toContain("/shared/abc-123-def");
    });
    class FakeClipboardItem { constructor(public data: Record<string, Promise<Blob>>) {} }
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    Object.assign(navigator.clipboard, { write });
    let resolveLink: (v: { uuid: string; expires_at: string }) => void = () => {};
    vi.mocked(createShareLink).mockReturnValue(new Promise((r) => { resolveLink = r; }));
    render(<ShareButton watchId={1} />);
    fireEvent.click(screen.getByText("Share"));
    expect(write).toHaveBeenCalledTimes(1); // before the link exists
    resolveLink({ uuid: "abc-123-def", expires_at: "" });
    expect(await screen.findByText("Link copied")).toBeInTheDocument();
    vi.unstubAllGlobals();
    Object.assign(navigator.clipboard, { write: undefined });
  });
});
