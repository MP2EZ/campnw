import { describe, test, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ApiError } from "../lib/network";

const mockGetTrip = vi.fn();
vi.mock("../api", () => ({
  getTrip: (...a: unknown[]) => mockGetTrip(...a),
  updateTrip: vi.fn(),
  deleteTrip: vi.fn(),
  removeCampgroundFromTrip: vi.fn(),
  createShareLink: vi.fn(),
  track: vi.fn(),
}));
const USER = { id: 1, email: "a@b.c" };
vi.mock("../hooks/useAuth", () => ({ useAuth: () => ({ user: USER }) }));

import TripDetail from "../pages/TripDetail";

function renderTrip() {
  render(
    <MemoryRouter initialEntries={["/trips/7"]}>
      <Routes><Route path="/trips/:tripId" element={<TripDetail />} /></Routes>
    </MemoryRouter>,
  );
}

describe("TripDetail (item 19)", () => {
  test("only a 404 is \"Trip not found\"", async () => {
    mockGetTrip.mockRejectedValueOnce(new ApiError(404, "Trip not found"));
    renderTrip();
    expect(await screen.findByText("Trip not found.")).toBeInTheDocument();
  });

  test("a failed load offers Try again", async () => {
    mockGetTrip.mockRejectedValueOnce(new TypeError("Load failed"));
    renderTrip();
    expect(await screen.findByRole("alert")).toHaveTextContent(/no connection/i);
    expect(screen.queryByText("Trip not found.")).not.toBeInTheDocument();
    mockGetTrip.mockResolvedValueOnce({ id: 7, name: "Rainier Weekend", campgrounds: [] });
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(await screen.findByText("Rainier Weekend")).toBeInTheDocument();
  });
});
