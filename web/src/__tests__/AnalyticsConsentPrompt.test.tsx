import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";

const state = vi.hoisted(() => ({
  consent: "pending" as "pending" | "granted" | "denied" | null,
  listeners: [] as ((c: string, s: string) => void)[],
  setConsent: vi.fn(),
}));

vi.mock("../lib/analyticsConsent", () => ({
  getConsent: () => state.consent,
  setConsent: (...a: unknown[]) => state.setConsent(...a),
  onConsentChange: (l: (c: string, s: string) => void) => {
    state.listeners.push(l);
    return () => {};
  },
}));

import { AnalyticsConsentPrompt } from "../components/AnalyticsConsentPrompt";

describe("AnalyticsConsentPrompt (item 14)", () => {
  beforeEach(() => {
    state.consent = "pending";
    state.listeners = [];
    state.setConsent.mockClear();
  });

  test("asks an undecided device, with two equal answers and no dismiss", () => {
    render(<AnalyticsConsentPrompt />);
    expect(screen.getByRole("dialog", { name: /share usage analytics/i })).toBeInTheDocument();
    const allow = screen.getByRole("button", { name: "Allow" });
    const deny = screen.getByRole("button", { name: "Don't Allow" });
    expect(allow.className).toBe(deny.className);
    expect(screen.getAllByRole("button")).toHaveLength(2);
  });

  test.each([
    ["Allow", true],
    ["Don't Allow", false],
  ])("%s records the choice", (label, granted) => {
    render(<AnalyticsConsentPrompt />);
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(state.setConsent).toHaveBeenCalledWith(granted, "consent_prompt");
  });

  test("closes once a choice exists (answered, or the account's applied)", () => {
    render(<AnalyticsConsentPrompt />);
    act(() => state.listeners.forEach((l) => l("granted", "account")));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  test.each(["granted", "denied", null] as const)("not shown when consent is %s", (c) => {
    state.consent = c;
    render(<AnalyticsConsentPrompt />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
