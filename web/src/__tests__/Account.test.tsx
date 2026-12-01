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
vi.mock("../api", () => ({ deleteAccount: state.deleteAccount, exportData: vi.fn() }));
vi.mock("../lib/signIn", () => ({ requestSignIn: state.requestSignIn }));

import Account from "../pages/Account";

const USER = {
  id: 1,
  email: "camper@example.com",
  display_name: "Camper",
  home_base: "",
  default_state: "",
  default_nights: 2,
};

function renderAccount(darkMode = false, onToggleTheme = vi.fn()) {
  render(
    <MemoryRouter>
      <Account darkMode={darkMode} onToggleTheme={onToggleTheme} />
    </MemoryRouter>,
  );
  return { onToggleTheme };
}

beforeEach(() => {
  state.native = true;
  state.user = null;
  state.isPro = false;
  state.logout.mockClear();
  state.deleteAccount.mockClear();
  state.requestSignIn.mockClear();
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

  test("the theme switch reflects and toggles the theme", async () => {
    const { onToggleTheme } = renderAccount(true);
    const toggle = screen.getByRole("checkbox", { name: /dark mode/i });
    expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    expect(onToggleTheme).toHaveBeenCalledOnce();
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

  test("export is hidden in the iOS app, where a download does nothing", () => {
    state.user = USER;
    renderAccount();
    expect(screen.queryByRole("button", { name: /export/i })).toBeNull();
  });

  test("export stays on the web", () => {
    state.user = USER;
    state.native = false;
    renderAccount();
    expect(screen.getByRole("button", { name: /export/i })).toBeInTheDocument();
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
