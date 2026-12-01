import { describe, test, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { TabBar } from "../components/TabBar";

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderAt(path: string) {
  const onSelect = vi.fn();
  const onReselect = vi.fn();
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes><Route path="*" element={<Where />} /></Routes>
      <TabBar onSelect={onSelect} onReselect={onReselect} />
    </MemoryRouter>,
  );
  return { onSelect, onReselect, nav: screen.getByRole("navigation", { name: "Tabs" }) };
}

describe("TabBar", () => {
  test("shows the four tabs in order", () => {
    const { nav } = renderAt("/");
    const names = Array.from(nav.querySelectorAll("a")).map((el) => el.textContent);
    expect(names).toEqual(["Search", "Watchlist", "Trips", "Account"]);
  });

  test("marks the current tab root as the page", () => {
    const { nav } = renderAt("/trips");
    expect(within(nav).getByRole("link", { name: "Trips" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Search" })).not.toHaveAttribute("aria-current");
  });

  test("a secondary page marks its tab current without claiming to be its root", () => {
    const { nav } = renderAt("/privacy");
    const account = within(nav).getByRole("link", { name: "Account" });
    expect(account).toHaveClass("is-current");
    expect(account).toHaveAttribute("aria-current", "true");
  });

  test("Watchlist is a tab with its own page", () => {
    const { nav } = renderAt("/watchlist");
    const tab = within(nav).getByRole("link", { name: "Watchlist" });
    expect(tab).toHaveAttribute("href", "/watchlist");
    expect(tab).toHaveAttribute("aria-current", "page");
  });

  test("another tab asks App to switch to it", async () => {
    const { nav, onSelect, onReselect } = renderAt("/");
    await userEvent.click(within(nav).getByRole("link", { name: "Watchlist" }));
    expect(onSelect).toHaveBeenCalledWith("watchlist");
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
        <TabBar onSelect={() => {}} onReselect={() => {}} />
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByLabelText("Where"));
    expect(screen.queryByRole("navigation", { name: "Tabs" })).toBeNull();
    expect(document.documentElement).toHaveClass("tabbar-hidden");
    await userEvent.click(document.body);
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByRole("navigation", { name: "Tabs" })).toBeInTheDocument();
    expect(document.documentElement).not.toHaveClass("tabbar-hidden");
  });
});
