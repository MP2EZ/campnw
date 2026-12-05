import { describe, test, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import Privacy from "../pages/Privacy";
import Terms from "../pages/Terms";

function renderPage(page: React.ReactElement) {
  return render(
    <HelmetProvider>
      <MemoryRouter>{page}</MemoryRouter>
    </HelmetProvider>,
  );
}

describe("Privacy page", () => {
  test("renders the h1 and last-updated stamp", () => {
    renderPage(<Privacy />);
    expect(
      screen.getByRole("heading", { level: 1, name: /privacy policy/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/last updated: 2026-12-04/i)).toBeInTheDocument();
  });

  test("names every third-party service we share data with", () => {
    // Guards against drift: if someone adds a new third-party
    // integration and forgets to update Privacy, this test fires.
    renderPage(<Privacy />);
    const required = [
      "Supabase",
      "Stripe",
      "PostHog",
      "Mapbox",
      "Visual Crossing",
      "Cloudflare",
      "Anthropic",
      "Nominatim",
      "Apple Push Notification service",
      "ntfy",
      "Pushover",
      "Fly.io",
      "GitHub",
      "Google Fonts",
    ];
    for (const name of required) {
      const matches = screen.getAllByText(new RegExp(name));
      expect(matches.length).toBeGreaterThan(0);
    }
  });

  test("links to the support email", () => {
    renderPage(<Privacy />);
    const mailtos = screen.getAllByRole("link", {
      name: /hello@campable\.co/i,
    });
    expect(mailtos.length).toBeGreaterThan(0);
    expect(mailtos[0].getAttribute("href")).toBe(
      "mailto:hello@campable.co",
    );
  });
});

describe("Privacy page accuracy", () => {
  // Each of these was wrong before 2026-11-29 (MAINT-16).
  test("says Supabase handles sign-in only, not our database", () => {
    renderPage(<Privacy />);
    expect(screen.getByText(/sign-in only/i)).toBeInTheDocument();
    expect(screen.queryByText(/primary database/i)).not.toBeInTheDocument();
  });

  test("doesn't claim replays never contain anything you entered", () => {
    renderPage(<Privacy />);
    expect(screen.queryByText(/never contain what you entered/i)).not.toBeInTheDocument();
    expect(screen.getByText(/can appear in a replay/i)).toBeInTheDocument();
    // posthog-init.js sets disable_session_recording in native (MAINT-15).
    expect(screen.getByText(/app doesn.t record\s+replays/i)).toBeInTheDocument();
  });

  test("covers the iPhone app and account deletion billing", () => {
    renderPage(<Privacy />);
    expect(screen.getAllByText(/iPhone app/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/no refund for the rest of the billing period/i)).toBeInTheDocument();
  });
});

describe("Terms page", () => {
  test("renders the h1 and last-updated stamp", () => {
    renderPage(<Terms />);
    expect(
      screen.getByRole("heading", { level: 1, name: /terms of service/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/last updated: 2026-12-04/i)).toBeInTheDocument();
  });

  test("states the refund policy explicitly", () => {
    // Stripe's account review looks for a stated refund policy (MAINT-32:
    // no refunds; cancel any time, Pro runs to the end of the paid period).
    renderPage(<Terms />);
    expect(
      screen.getByRole("heading", { level: 2, name: /refund policy/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/payments aren.t refunded/i)).toBeInTheDocument();
    expect(screen.getByText(/until the end of the period you.ve paid for/i)).toBeInTheDocument();
    expect(screen.queryByText(/within 30 days/i)).not.toBeInTheDocument();
  });

  test("names Washington as governing jurisdiction", () => {
    renderPage(<Terms />);
    expect(screen.getByText(/State of Washington/)).toBeInTheDocument();
  });

  test("links back to /pricing", () => {
    renderPage(<Terms />);
    const link = screen.getByRole("link", { name: /pricing/i });
    expect(link.getAttribute("href")).toBe("/pricing");
  });
});
