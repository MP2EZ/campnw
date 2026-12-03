import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { useEffect } from "react";

// Item 53: the app's upgrade link carries only the person's analytics
// answer, never their PostHog id.
const { open, consent } = vi.hoisted(() => ({
  open: vi.fn(),
  consent: { value: "denied" as string | null },
}));

vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true } }));
vi.mock("@capacitor/browser", () => ({ Browser: { open } }));
vi.mock("../lib/analyticsConsent", () => ({ getConsent: () => consent.value }));
vi.mock("../hooks/useAuth", () => ({ useAuth: () => ({ user: null, loading: false }) }));
vi.mock("../api", () => ({
  getBillingStatus: vi.fn(),
  getPosthog: () => ({ get_distinct_id: () => "ph-123", register: vi.fn() }),
  track: vi.fn(),
  openBillingPortal: vi.fn(),
  startCheckout: vi.fn(),
}));

import { BillingProvider, useBilling } from "../hooks/useBilling";

function Upgrade() {
  const { startCheckout } = useBilling();
  useEffect(() => { void startCheckout(); }, [startCheckout]);
  return null;
}

async function handoffUrl(): Promise<URL> {
  render(<BillingProvider><Upgrade /></BillingProvider>);
  await waitFor(() => expect(open).toHaveBeenCalled());
  return new URL(open.mock.calls[0][0].url);
}

describe("native upgrade handoff", () => {
  beforeEach(() => open.mockClear());

  test.each([["denied"], ["pending"], [null]])("%s → analytics=off", async (c) => {
    consent.value = c;
    const url = await handoffUrl();
    expect(url.searchParams.get("analytics")).toBe("off");
    expect(url.search).not.toContain("ph-123");
  });

  test("granted → analytics=on, still no id", async () => {
    consent.value = "granted";
    const url = await handoffUrl();
    expect(url.searchParams.get("analytics")).toBe("on");
    expect(url.searchParams.has("ph_distinct_id")).toBe(false);
  });
});
