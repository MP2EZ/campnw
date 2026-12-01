import { describe, test, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { TabBar } from "../components/TabBar";

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderAt(path: string) {
  const onWatchlist = vi.fn();
  const onReselect = vi.fn();
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes><Route path="*" element={<Where />} /></Routes>
      <TabBar onWatchlist={onWatchlist} onReselect={onReselect} />
    </MemoryRouter>,
  );
  return { onWatchlist, onReselect, nav: screen.getByRole("navigation", { name: "Tabs" }) };
}

describe("TabBar", () => {
  test("shows the four tabs in order", () => {
    const { nav } = renderAt("/");
    const names = Array.from(nav.querySelectorAll("a, button")).map((el) => el.textContent);
    expect(names).toEqual(["Search", "Watchlist", "Trips", "Account"]);
  });

  test("marks the current tab root as the page", () => {
    const { nav } = renderAt("/trips");
    expect(within(nav).getByRole("link", { name: "Trips" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Search" })).not.toHaveAttribute("aria-current");
  });

  test("a secondary page highlights its tab without claiming to be its root", () => {
    const { nav } = renderAt("/privacy");
    const account = within(nav).getByRole("link", { name: "Account" });
    expect(account).toHaveClass("is-current");
    expect(account).not.toHaveAttribute("aria-current");
  });

  test("Watchlist is a dialog button, never the current page", async () => {
    const { nav, onWatchlist } = renderAt("/");
    const btn = within(nav).getByRole("button", { name: "Watchlist" });
    expect(btn).toHaveAttribute("aria-haspopup", "dialog");
    expect(btn).not.toHaveAttribute("aria-current");
    await userEvent.click(btn);
    expect(onWatchlist).toHaveBeenCalledOnce();
  });

  test("another tab navigates to its root", async () => {
    const { nav, onReselect } = renderAt("/");
    await userEvent.click(within(nav).getByRole("link", { name: "Account" }));
    expect(screen.getByTestId("where")).toHaveTextContent("/account");
    expect(onReselect).not.toHaveBeenCalled();
  });

  test("tapping the current tab asks to reset it instead of navigating", async () => {
    const { nav, onReselect } = renderAt("/trips/t1");
    await userEvent.click(within(nav).getByRole("link", { name: "Trips" }));
    expect(onReselect).toHaveBeenCalledWith("trips");
    expect(screen.getByTestId("where")).toHaveTextContent("/trips/t1");
  });
});

describe("TabBar while typing", () => {
  test("hides while a text field has focus", async () => {
    render(
      <MemoryRouter>
        <input aria-label="Where" />
        <TabBar onWatchlist={() => {}} onReselect={() => {}} />
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByLabelText("Where"));
    expect(screen.queryByRole("navigation", { name: "Tabs" })).toBeNull();
    await userEvent.click(document.body);
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByRole("navigation", { name: "Tabs" })).toBeInTheDocument();
  });
});
