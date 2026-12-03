import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

const state = vi.hoisted(() => ({
  native: true,
  user: null as null | Record<string, unknown>,
  isPro: false,
  logout: vi.fn(async () => {}),
  deleteAccount: vi.fn(async () => {}),
  requestSignIn: vi.fn(),
  exportData: vi.fn(async () => ({ watches: [] }) as unknown),
  shareTextFile: vi.fn(async () => true),
  analyticsOn: false as boolean | null,
  setAnalytics: vi.fn(),
}));

vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => state.native } }));
vi.mock("../hooks/useAuth", () => ({
  useAuth: () => ({ user: state.user, logout: state.logout, updateProfile: vi.fn() }),
}));
vi.mock("../hooks/useBilling", () => ({
  useBilling: () => ({
    isPro: state.isPro,
    status: { configured: true, subscription_expires_at: "" },
    openPortal: vi.fn(),
    startCheckout: vi.fn(),
  }),
}));
vi.mock("../api", () => ({ deleteAccount: state.deleteAccount, exportData: state.exportData }));
vi.mock("../lib/shareFile", () => ({ shareTextFile: state.shareTextFile }));
vi.mock("../lib/signIn", () => ({ requestSignIn: state.requestSignIn }));
vi.mock("../hooks/useAnalyticsConsent", () => ({
  useAnalyticsConsent: () => [state.analyticsOn, state.setAnalytics],
}));

import Account from "../pages/Account";
import type { ThemePref } from "../lib/theme";

const USER = {
  id: 1,
  email: "camper@example.com",
  display_name: "Camper",
  home_base: "",
  default_state: "",
  default_nights: 2,
};

function renderAccount(themePref: ThemePref = "system", onThemeChange = vi.fn()) {
  render(
    <MemoryRouter>
      <Account themePref={themePref} onThemeChange={onThemeChange} />
    </MemoryRouter>,
  );
  return { onThemeChange };
}

beforeEach(() => {
  state.native = true;
  state.user = null;
  state.isPro = false;
  state.logout.mockClear();
  state.deleteAccount.mockClear();
  state.requestSignIn.mockClear();
  state.analyticsOn = false;
  state.setAnalytics.mockClear();
  state.exportData.mockClear();
  state.exportData.mockImplementation(async () => ({ watches: [] }));
  state.shareTextFile.mockClear();
});

describe("Account tab", () => {
  test("has an Account heading", () => {
    renderAccount();
    expect(screen.getByRole("heading", { level: 1, name: "Account" })).toBeInTheDocument();
  });

  test("signed out: offers sign-in", async () => {
    renderAccount();
    await userEvent.click(screen.getByRole("button", { name: /sign in/i }));
    expect(state.requestSignIn).toHaveBeenCalledWith("account_tab");
    expect(screen.queryByRole("button", { name: /sign out/i })).toBeNull();
  });

  test("holds the legal links the footer had, without Pricing", () => {
    renderAccount();
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["/about", "/privacy", "/terms", "mailto:hello@campable.co"]);
  });

  test("Appearance is a System / Light / Dark choice showing the current one", async () => {
    const { onThemeChange } = renderAccount("dark");
    const group = screen.getByRole("radiogroup", { name: "Appearance" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => (r as HTMLInputElement).value)).toEqual(["system", "light", "dark"]);
    expect(within(group).getByRole("radio", { name: "Dark" })).toBeChecked();
    await userEvent.click(within(group).getByRole("radio", { name: /System/ }));
    expect(onThemeChange).toHaveBeenCalledWith("system");
  });

  test("signed in: shows the account and signs out", async () => {
    state.user = USER;
    renderAccount();
    expect(screen.getByText("camper@example.com")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(state.logout).toHaveBeenCalledOnce();
  });

  test("Pro sees Manage subscription; Free sees Upgrade", () => {
    state.user = USER;
    state.isPro = true;
    renderAccount();
    expect(screen.getByRole("button", { name: "Manage subscription" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Upgrade to Pro" })).toBeNull();
  });

  test("in the iOS app, export hands the file to the share sheet", async () => {
    state.user = USER;
    renderAccount();
    await userEvent.click(screen.getByRole("button", { name: "Export data" }));
    expect(state.shareTextFile).toHaveBeenCalledWith("campable-data.json", JSON.stringify({ watches: [] }, null, 2));
  });

  test("a failed export says so", async () => {
    state.user = USER;
    state.exportData.mockImplementation(async () => { throw new Error("500"); });
    renderAccount();
    await userEvent.click(screen.getByRole("button", { name: "Export data" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't export your data");
    expect(state.shareTextFile).not.toHaveBeenCalled();
  });

  test("export on the web downloads, without the share sheet", async () => {
    state.user = USER;
    state.native = false;
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    renderAccount();
    await userEvent.click(screen.getByRole("button", { name: "Export data" }));
    expect(click).toHaveBeenCalledOnce();
    expect(state.shareTextFile).not.toHaveBeenCalled();
    click.mockRestore();
  });

  test("delete is a separate confirmation step", async () => {
    state.user = USER;
    renderAccount();
    await userEvent.click(screen.getByRole("button", { name: /delete account/i }));
    expect(state.deleteAccount).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { level: 1, name: "Delete account" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /delete my account permanently/i }));
    expect(state.deleteAccount).toHaveBeenCalledOnce();
    expect(state.logout).toHaveBeenCalledOnce();
  });

  test("cancelling the delete goes back to the list", async () => {
    state.user = USER;
    renderAccount();
    await userEvent.click(screen.getByRole("button", { name: /delete account/i }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("heading", { level: 1, name: "Account" })).toBeInTheDocument();
    expect(state.deleteAccount).not.toHaveBeenCalled();
  });

  test("shows the app version", () => {
    renderAccount();
    expect(within(document.body).getByText(/^Campable \d+\.\d+\.\d+/)).toBeInTheDocument();
  });
});

describe("analytics switch (item 14)", () => {
  test("signed out too: it's this device's choice", async () => {
    renderAccount();
    const sw = screen.getByRole("switch", { name: /share usage analytics/i });
    expect(sw).not.toBeChecked();
    await userEvent.click(sw);
    expect(state.setAnalytics).toHaveBeenCalledWith(true);
  });

  test("shows the current choice and turns it off", async () => {
    state.analyticsOn = true;
    state.user = USER;
    renderAccount();
    const sw = screen.getByRole("switch", { name: /share usage analytics/i });
    expect(sw).toBeChecked();
    await userEvent.click(sw);
    expect(state.setAnalytics).toHaveBeenCalledWith(false);
  });

  test("hidden while PostHog can't report a state", () => {
    state.analyticsOn = null;
    renderAccount();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });
});
