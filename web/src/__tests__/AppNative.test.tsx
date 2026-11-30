import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";

const native = vi.hoisted(() => ({ on: true }));
vi.mock("@capacitor/core", async (orig) => {
  const real = await orig<typeof import("@capacitor/core")>();
  return { ...real, Capacitor: { ...real.Capacitor, isNativePlatform: () => native.on } };
});
vi.mock("@capacitor/status-bar", () => ({
  StatusBar: { setStyle: vi.fn(async () => {}) },
  Style: { Dark: "DARK", Light: "LIGHT" },
}));
vi.mock("../hooks/useAuth", () => ({
  useAuth: () => ({
    user: null, loading: false, login: vi.fn(), signup: vi.fn(),
    logout: vi.fn(), updateProfile: vi.fn(), refresh: vi.fn(),
  }),
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("../hooks/useBilling", () => ({
  useBilling: () => ({
    isPro: false, status: null, watchLimit: 3, loading: false,
    refresh: vi.fn(), openPortal: vi.fn(), startCheckout: vi.fn(),
  }),
}));
vi.mock("../hooks/useNativePushSync", () => ({ useNativePushSync: () => {} }));

import App from "../App";

globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => [] })) as unknown as typeof fetch;

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <Where />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  native.on = true;
});

describe("App in the iOS shell", () => {
  test("shows the tab bar and no footer or menu button", () => {
    renderAt("/");
    expect(screen.getByRole("navigation", { name: "Tabs" })).toBeInTheDocument();
    expect(screen.queryByRole("contentinfo")).toBeNull();
    expect(screen.queryByRole("button", { name: "Menu" })).toBeNull();
  });

  test("a secondary page shows Back to its tab", async () => {
    renderAt("/privacy");
    expect(await screen.findByRole("button", { name: "Back to Account" })).toBeInTheDocument();
  });

  test("Back with no history goes to the parent tab", async () => {
    renderAt("/terms");
    await userEvent.click(await screen.findByRole("button", { name: "Back to Account" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/account");
  });

  test("Back returns to the page before it", async () => {
    renderAt("/account");
    await userEvent.click(await screen.findByRole("link", { name: "Privacy" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/privacy");
    await userEvent.click(await screen.findByRole("button", { name: "Back to Account" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/account");
  });

  test("the Watchlist tab opens the watchlist", async () => {
    renderAt("/");
    const tabs = screen.getByRole("navigation", { name: "Tabs" });
    await userEvent.click(within(tabs).getByRole("button", { name: "Watchlist" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });
});

describe("App on the web", () => {
  test("keeps the footer and has no tab bar", () => {
    native.on = false;
    renderAt("/");
    expect(screen.getByRole("contentinfo")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Tabs" })).toBeNull();
  });
});
