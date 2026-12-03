import { describe, test, expect, beforeEach, vi } from "vitest";

/**
 * Item 14 (App Review 5.1.1(ii)): the iOS app asks before any analytics, the
 * choice can be changed in the app, and the account keeps it so the server
 * can honour it. The account's choice wins once one is recorded.
 */

const { mockPh, mockTrack } = vi.hoisted(() => {
  let status: "granted" | "denied" | "pending" = "pending";
  const ph = {
    get_explicit_consent_status: vi.fn(() => status),
    opt_in_capturing: vi.fn(() => { status = "granted"; }),
    opt_out_capturing: vi.fn(() => { status = "denied"; }),
    has_opted_out_capturing: vi.fn(() => status !== "granted"),
    reset: vi.fn(() => { status = "pending"; }),
    __set: (s: "granted" | "denied" | "pending") => { status = s; },
  };
  return { mockPh: ph, mockTrack: vi.fn() };
});

let posthog: typeof mockPh | undefined = mockPh;
vi.mock("../api", () => ({
  getPosthog: () => posthog,
  track: (...a: unknown[]) => mockTrack(...a),
}));

import {
  getConsent,
  setConsent,
  reconcileConsent,
  resetAnalyticsKeepingConsent,
  onConsentChange,
} from "../lib/analyticsConsent";

describe("analyticsConsent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    posthog = mockPh;
    mockPh.__set("pending");
  });

  test("reads PostHog's explicit status", () => {
    expect(getConsent()).toBe("pending");
    mockPh.__set("denied");
    expect(getConsent()).toBe("denied");
  });

  test("unknown when PostHog (or its consent API) isn't there", () => {
    posthog = undefined;
    expect(getConsent()).toBeNull();
  });

  test("allowing opts in without PostHog's own $opt_in event", () => {
    setConsent(true, "consent_prompt");
    expect(mockPh.opt_in_capturing).toHaveBeenCalledWith({ captureEventName: false });
    expect(mockTrack).toHaveBeenCalledWith("analytics_opt_in", { surface: "consent_prompt" });
  });

  test("declining reports first, then stops capture", () => {
    const order: string[] = [];
    mockTrack.mockImplementation(() => order.push("track"));
    mockPh.opt_out_capturing.mockImplementationOnce(() => { order.push("opt_out"); });
    setConsent(false, "account");
    expect(order).toEqual(["track", "opt_out"]);
  });

  test("listeners hear who made the change", () => {
    const heard = vi.fn();
    const off = onConsentChange(heard);
    setConsent(true, "account");
    expect(heard).toHaveBeenLastCalledWith("granted", "user");
    reconcileConsent("denied");
    expect(heard).toHaveBeenLastCalledWith("denied", "account");
    off();
    setConsent(true, "account");
    expect(heard).toHaveBeenCalledTimes(2);
  });

  describe("reconcileConsent (account vs device)", () => {
    test("nothing recorded anywhere: nothing to do", () => {
      expect(reconcileConsent("")).toBeNull();
      expect(mockPh.opt_in_capturing).not.toHaveBeenCalled();
      expect(mockPh.opt_out_capturing).not.toHaveBeenCalled();
    });

    test("device choice, none on the account: push it to the account", () => {
      mockPh.__set("denied");
      expect(reconcileConsent("")).toBe("denied");
    });

    test("account choice applies to an undecided device, silently", () => {
      expect(reconcileConsent("granted")).toBeNull();
      expect(mockPh.opt_in_capturing).toHaveBeenCalled();
      expect(mockTrack).not.toHaveBeenCalled();
    });

    test("account choice wins over a different device choice", () => {
      mockPh.__set("granted");
      expect(reconcileConsent("denied")).toBeNull();
      expect(mockPh.opt_out_capturing).toHaveBeenCalled();
      expect(getConsent()).toBe("denied");
    });

    test("same on both: nothing to do", () => {
      mockPh.__set("granted");
      expect(reconcileConsent("granted")).toBeNull();
      expect(mockPh.opt_in_capturing).not.toHaveBeenCalled();
    });

    test("device status unknown: still applies the account's choice", () => {
      mockPh.get_explicit_consent_status.mockReturnValueOnce(undefined as never);
      expect(reconcileConsent("denied")).toBeNull();
      expect(mockPh.opt_out_capturing).toHaveBeenCalled();
    });
  });

  describe("resetAnalyticsKeepingConsent (sign-out)", () => {
    test("a granted device stays granted after reset", () => {
      mockPh.__set("granted");
      resetAnalyticsKeepingConsent();
      expect(mockPh.reset).toHaveBeenCalled();
      expect(getConsent()).toBe("granted");
    });

    test("a declined device stays declined after reset", () => {
      mockPh.__set("denied");
      resetAnalyticsKeepingConsent();
      expect(getConsent()).toBe("denied");
    });

    test("an undecided device stays undecided", () => {
      resetAnalyticsKeepingConsent();
      expect(mockPh.opt_in_capturing).not.toHaveBeenCalled();
      expect(mockPh.opt_out_capturing).not.toHaveBeenCalled();
    });
  });
});
