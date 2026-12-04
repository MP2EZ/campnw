import { beforeEach, describe, expect, test, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SearchBar from "../results/SearchBar";
import { SearchContext, type SearchContextValue } from "../contexts/SearchContext";
import type { SearchParams } from "../api";
import { answerSentence } from "../results/answer";

const locate = vi.fn();
vi.mock("../lib/nearMe", async (orig) => ({
  ...(await orig<typeof import("../lib/nearMe")>()),
  locate: () => locate(),
}));
vi.mock("../api", async (orig) => ({ ...(await orig<typeof import("../api")>()), track: vi.fn() }));

const JUNE: SearchParams = {
  start_date: "2027-06-01", end_date: "2027-06-30", mode: "find", nights: 2,
  days_of_week: "4,5,6", from_location: "seattle", max_drive: 180, people: 2,
};

const ctx = (searchParams: SearchParams | null): SearchContextValue =>
  ({ results: null, loading: false, searchDates: null, searchParams, sourceFilter: new Set(), filteredResults: [] });

function setup(params: SearchParams = JUNE) {
  const onSearch = vi.fn();
  render(
    <SearchContext.Provider value={ctx(params)}>
      <SearchBar onSearch={onSearch} />
    </SearchContext.Provider>,
  );
  const bar = screen.getByRole("search", { name: "Campsite search" });
  return { onSearch, bar, where: () => within(bar).getByRole("button", { name: /^Where/ }) };
}

beforeEach(() => locate.mockReset());

describe("Use my location (FEAT-25)", () => {
  test("doesn't ask for location until tapped", async () => {
    const user = userEvent.setup();
    const { where } = setup();
    await user.click(where());
    expect(locate).not.toHaveBeenCalled();
    await user.selectOptions(screen.getAllByLabelText("Drive from")[0], "portland");
    expect(locate).not.toHaveBeenCalled();
  });

  test("a fix selects Your location and searches from here, never a number", async () => {
    locate.mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    const { where, onSearch, bar } = setup();
    await user.click(where());
    await user.click(screen.getAllByRole("button", { name: "Use my location" })[0]);
    const select = screen.getAllByLabelText("Drive from")[0] as HTMLSelectElement;
    expect(select.value).toBe("here");
    expect(select.selectedOptions[0].textContent).toBe("Your location");
    expect(screen.getAllByRole("status").some((s) => s.textContent === "Using your location.")).toBe(true);
    await user.click(within(bar).getAllByRole("button", { name: "Search" })[0]);
    expect(onSearch.mock.calls[0][0].from_location).toBe("here");
    expect(where()).toHaveTextContent("Near you");
  });

  test("a refusal keeps the city and says what to do", async () => {
    locate.mockResolvedValue({ ok: false, reason: "denied" });
    const user = userEvent.setup();
    const { where } = setup();
    await user.click(where());
    const button = screen.getAllByRole("button", { name: "Use my location" })[0];
    await user.click(button);
    expect((screen.getAllByLabelText("Drive from")[0] as HTMLSelectElement).value).toBe("seattle");
    const status = document.getElementById(button.getAttribute("aria-describedby")!)!;
    expect(status).toHaveTextContent(/blocked|off/i);
    expect(status).toHaveTextContent(/pick a city/);
  });

  test("no fix lets the person try again", async () => {
    locate.mockResolvedValueOnce({ ok: false, reason: "unavailable" }).mockResolvedValueOnce({ ok: true });
    const user = userEvent.setup();
    const { where } = setup();
    await user.click(where());
    const button = screen.getAllByRole("button", { name: "Use my location" })[0];
    await user.click(button);
    expect(document.getElementById(button.getAttribute("aria-describedby")!)).toHaveTextContent(/Try again/);
    await user.click(button);
    expect((screen.getAllByLabelText("Drive from")[0] as HTMLSelectElement).value).toBe("here");
  });

  test("the answer says 'of you', not coordinates", () => {
    const s = answerSentence({
      params: { ...JUNE, from_location: "here" }, open: 3, checked: 10, notReleased: 0, loading: false, failed: false,
    } as never);
    expect(s).toMatch(/within 3 hours of you\./);
  });
});
