import { describe, test, expect, beforeEach, vi } from "vitest";
import { render, screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import type { BillingStatus } from "../api";
import { trackReconnect } from "./reconnect";

// The real BillingProvider under the account menu and the Account page: a
// plan we couldn't load must never read as Free, or let someone delete a
// Pro account without hearing that it ends unrefunded (item 65).

const auth = vi.hoisted(() => ({ user: null as null | Record<string, unknown> }));
const getBillingStatus = vi.hoisted(() => vi.fn());

vi.mock("../hooks/useAuth", () => ({
  useAuth: () => ({ user: auth.user, loading: false, logout: vi.fn(), updateProfile: vi.fn() }),
}));
vi.mock("../api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api")>()),
  getBillingStatus,
}));

import { BillingProvider } from "../hooks/useBilling";
import { UserMenu } from "../components/UserMenu";
import Account from "../pages/Account";

const USER = {
  id: 1, email: "camper@example.com", display_name: "Camper",
  home_base: "", default_state: "", default_nights: 2,
};
const FREE: BillingStatus = {
  subscription_status: "free", subscription_expires_at: "", has_stripe_customer: false,
  is_pro: false, watch_limit: 3, planner_session_limit: 3, configured: true,
};
const PRO: BillingStatus = {
  ...FREE, subscription_status: "pro", has_stripe_customer: true, is_pro: true,
  watch_limit: null, planner_session_limit: 20,
};

const PRO_WARNING = /Pro ends now, and the rest of your paid period isn't refunded/;
const MAYBE_PRO_WARNING = /If you have Pro, it ends now, and the rest of your paid period isn't refunded/;

const menuTree = () => (
  <MemoryRouter><BillingProvider><UserMenu /></BillingProvider></MemoryRouter>
);
const accountTree = () => (
  <MemoryRouter>
    <BillingProvider><Account themePref="system" onThemeChange={vi.fn()} /></BillingProvider>
  </MemoryRouter>
);

/** Render and let the first billing load settle. */
async function show(tree: React.ReactElement) {
  const view = render(tree);
  await act(async () => {});
  return view;
}

const openMenu = async (item: string) => {
  await userEvent.click(screen.getByRole("button", { name: "Camper" }));
  await userEvent.click(screen.getByRole("button", { name: item }));
};

const expectNoPlanClaim = () => {
  expect(screen.queryByText("Free")).toBeNull();
  expect(screen.queryByRole("link", { name: "See pricing" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Upgrade to Pro" })).toBeNull();
};

beforeEach(() => {
  auth.user = USER;
  getBillingStatus.mockReset();
});

describe("account menu", () => {
  test("a failed load says so instead of Free, then recovers on reconnect", async () => {
    getBillingStatus.mockRejectedValue(new TypeError("Load failed"));
    const reconnect = trackReconnect();
    await show(menuTree());
    await openMenu("Billing");
    expect(screen.getByText("Couldn't load your plan")).toBeInTheDocument();
    expectNoPlanClaim();

    getBillingStatus.mockResolvedValue(PRO);
    await reconnect();
    expect(await screen.findByText("Pro ($5/mo)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Manage billing" })).toBeInTheDocument();
  });

  test("a load still in flight isn't Free either", async () => {
    getBillingStatus.mockReturnValue(new Promise(() => {}));
    await show(menuTree());
    await openMenu("Billing");
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expectNoPlanClaim();
  });

  test("right after sign-in, the signed-out plan isn't shown as the account's", async () => {
    auth.user = null;
    getBillingStatus.mockResolvedValueOnce(FREE).mockReturnValue(new Promise(() => {}));
    const { rerender } = await show(menuTree());
    auth.user = USER;
    rerender(menuTree());
    await openMenu("Billing");
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expectNoPlanClaim();
  });

  test("a loaded Free plan still says Free and offers Pro", async () => {
    getBillingStatus.mockResolvedValue(FREE);
    await show(menuTree());
    await openMenu("Billing");
    expect(screen.getByText("Free")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Upgrade to Pro" })).toBeInTheDocument();
  });
});

describe("a plan that may be out of date", () => {
  test("Free, but the re-check failed: the delete confirmation still warns", async () => {
    // Returning from Checkout loads the plan a second time.
    window.history.replaceState({}, "", "/?billing=success");
    getBillingStatus.mockResolvedValueOnce(FREE).mockRejectedValue(new TypeError("Load failed"));
    await show(menuTree());
    expect(getBillingStatus).toHaveBeenCalledTimes(2);
    await openMenu("Delete account");
    expect(screen.getByText(MAYBE_PRO_WARNING)).toBeInTheDocument();
  });

  test("switching accounts doesn't show the previous account's plan", async () => {
    getBillingStatus.mockResolvedValueOnce(FREE).mockReturnValue(new Promise(() => {}));
    const { rerender } = await show(menuTree());
    await openMenu("Billing");
    expect(screen.getByText("Free")).toBeInTheDocument();
    auth.user = { ...USER, id: 2 };
    rerender(menuTree());
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expectNoPlanClaim();
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete account" }));
    expect(screen.getByText(MAYBE_PRO_WARNING)).toBeInTheDocument();
  });
});

describe("Account page", () => {
  test("a load still in flight isn't Free", async () => {
    getBillingStatus.mockReturnValue(new Promise(() => {}));
    await show(accountTree());
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expectNoPlanClaim();
  });

  test("a failed load says so", async () => {
    getBillingStatus.mockRejectedValue(new TypeError("Load failed"));
    await show(accountTree());
    expect(screen.getByText("Couldn't load your plan")).toBeInTheDocument();
    expectNoPlanClaim();
  });
});

describe.each([
  ["account menu", menuTree, () => openMenu("Delete account")],
  ["Account page", accountTree, () =>
    userEvent.click(screen.getByRole("button", { name: /delete account/i }))],
])("delete confirmation, %s", (_where, tree, openDelete) => {
  test("Pro: says Pro ends unrefunded", async () => {
    getBillingStatus.mockResolvedValue(PRO);
    await show(tree());
    await openDelete();
    expect(screen.getByText(PRO_WARNING)).toBeInTheDocument();
  });

  test("failed load: warns in case the account is Pro", async () => {
    getBillingStatus.mockRejectedValue(new TypeError("Load failed"));
    await show(tree());
    await openDelete();
    expect(screen.getByText(MAYBE_PRO_WARNING)).toBeInTheDocument();
  });

  test("load in flight: warns in case the account is Pro", async () => {
    getBillingStatus.mockReturnValue(new Promise(() => {}));
    await show(tree());
    await openDelete();
    expect(screen.getByText(MAYBE_PRO_WARNING)).toBeInTheDocument();
  });

  test("Free: no mention of Pro", async () => {
    getBillingStatus.mockResolvedValue(FREE);
    await show(tree());
    await openDelete();
    expect(screen.getByText(/be undone/)).toBeInTheDocument();
    expect(screen.queryByText(/refunded/)).toBeNull();
  });
});
