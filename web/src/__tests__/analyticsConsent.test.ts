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
const shell = vi.hoisted(() => ({ native: false }));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => shell.native } }));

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
  markConsentSaved,
  clearUnsyncedConsent,
} from "../lib/analyticsConsent";

describe("analyticsConsent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    posthog = mockPh;
    mockPh.__set("pending");
    localStorage.clear();
    shell.native = false;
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
    markConsentSaved("granted");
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

  describe("a choice made here that the account hasn't saved yet", () => {
    test("a choice made before sign-in beats the account's older one", () => {
      // New phone: "Don't Allow" at first launch, then sign in to an
      // account that said yes on the old phone.
      setConsent(false, "consent_prompt");
      vi.clearAllMocks();
      expect(reconcileConsent("granted")).toBe("denied");
      expect(mockPh.opt_in_capturing).not.toHaveBeenCalled();
      expect(getConsent()).toBe("denied");
    });

    test("a failed save isn't undone by the next profile load", () => {
      mockPh.__set("granted");
      setConsent(false, "account");   // the PATCH fails: never marked saved
      expect(reconcileConsent("granted")).toBe("denied");
      expect(reconcileConsent("granted")).toBe("denied");
      expect(getConsent()).toBe("denied");
    });

    test("once saved, the account is in charge again", () => {
      setConsent(false, "account");
      markConsentSaved("denied");
      expect(reconcileConsent("granted")).toBeNull();
      expect(getConsent()).toBe("granted");
    });

    test("a stale save doesn't clear a newer choice", () => {
      setConsent(false, "account");
      setConsent(true, "account");
      markConsentSaved("denied");   // the first PATCH lands late
      expect(reconcileConsent("denied")).toBe("granted");
    });

    test("already matching: nothing to save", () => {
      setConsent(true, "account");
      expect(reconcileConsent("granted")).toBeNull();
      expect(reconcileConsent("denied")).toBeNull(); // marker was cleared
    });

    test("sign-out forgets an unsaved choice for the next account", () => {
      setConsent(false, "account");
      clearUnsyncedConsent();
      expect(reconcileConsent("granted")).toBeNull();
    });
  });

  describe("an app that hasn't had an answer yet (item 53)", () => {
    test("the app tells the account it's still asking, so the server waits", () => {
      shell.native = true;
      expect(reconcileConsent("")).toBe("pending");
    });

    test("the web never does: undecided there means the opt-out model", () => {
      expect(reconcileConsent("")).toBeNull();
    });

    test("an account marked pending is no choice: the device's answer goes up", () => {
      shell.native = true;
      mockPh.__set("granted");
      expect(reconcileConsent("pending")).toBe("granted");
    });

    test("pending on both: nothing to save, nothing applied", () => {
      shell.native = true;
      expect(reconcileConsent("pending")).toBeNull();
      expect(mockPh.opt_in_capturing).not.toHaveBeenCalled();
      expect(mockPh.opt_out_capturing).not.toHaveBeenCalled();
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
