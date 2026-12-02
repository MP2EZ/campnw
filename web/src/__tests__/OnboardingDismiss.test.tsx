import { describe, test, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

// DEBUG-38: App passed onClose={() => {}}, so a new user whose profile save
// failed could never get past the onboarding dialog.
const auth = vi.hoisted(() => ({
  updateProfile: vi.fn(async () => {
    throw new Error("Update failed: 500");
  }),
}));
vi.mock("../hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: 7, email: "new@example.com", display_name: "", onboarding_complete: false },
    loading: false, login: vi.fn(), signup: vi.fn(),
    logout: vi.fn(), updateProfile: auth.updateProfile, refresh: vi.fn(),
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

describe("onboarding in the app", () => {
  test("Skip closes the dialog even when the profile save fails", async () => {
    render(
      <MemoryRouter initialEntries={["/"]}>
        <App />
      </MemoryRouter>,
    );
    const dialog = await screen.findByRole("dialog", { name: "Welcome setup" });
    await userEvent.click(screen.getByRole("button", { name: "Skip" }));

    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(auth.updateProfile).toHaveBeenCalledWith({ onboarding_complete: true });
  });
});
