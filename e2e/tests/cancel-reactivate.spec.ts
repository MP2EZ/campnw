import { test, expect, type Page } from "@playwright/test";
import { signupFresh, skipOnboarding } from "../fixtures/auth";
import { payWithCard, waitForProBadge } from "../fixtures/stripe";

/**
 * Print what the Portal shows, so a Stripe change is readable from the CI log
 * without the trace. The repo's logs are public: strip URLs (they carry session
 * tokens) and emails.
 */
async function logPortal(page: Page): Promise<void> {
  const snapshot = await page.locator("body").ariaSnapshot();
  const redacted = snapshot
    .replace(/\/url: .*/g, "/url: <url>")
    .replace(/https?:\/\/\S+/g, "<url>")
    .replace(/\S+@\S+/g, "<email>");
  console.log(`Stripe Portal at failure:\n${redacted}`);
}

/**
 * Flow 4 — Cancel via Stripe Customer Portal.
 *
 * Validates the cancel half of the cancel/reactivate loop:
 *   signup → upgrade → cancel via Portal → "Pro until <date>" appears
 *
 * Why no reactivate assertion: Stripe Portal's reactivate UI varies
 * (button text, multi-step confirmation modals), webhook delivery
 * timing varies, and end-to-end "Pro until disappears" depends on
 * a Stripe → webhook → DB → BillingProvider chain that can take
 * 30-60+ seconds. The CANCEL half exercises exactly the same chain
 * (subscription.updated webhook fires for both cancel and reactivate)
 * and is the high-value assertion for v1.41.
 *
 * Total runtime: ~90-150s.
 */
test("New Pro user can cancel via Customer Portal", async ({ page }) => {
  test.setTimeout(180_000);

  // Step 1: signup + upgrade (same as smoke flow)
  await signupFresh(page, { displayName: "E2E Cancel" });
  await page.goto("/pricing");
  await skipOnboarding(page);
  await page.getByRole("button", { name: "Upgrade to Pro" }).click({ force: true });
  await expect(page).toHaveURL(/checkout\.stripe\.com/, { timeout: 30_000 });
  await payWithCard(page);
  await waitForProBadge(page);

  // Step 2: open billing portal and cancel
  await page.locator(".user-menu-trigger").click();
  await page.getByRole("button", { name: "Billing" }).click();
  await page.getByRole("button", { name: "Manage billing" }).click();
  await expect(page).toHaveURL(/billing\.stripe\.com/, { timeout: 30_000 });

  // Portal flow since 2026-12-03: the home page lists plans as links; the plan's
  // page has a "Cancel plan" link; that opens "Review your changes", with an
  // optional reason survey and a "Cancel plan" button that finalises. Stripe
  // said "Cancel subscription" before, so accept either word.
  //
  // Portal copy changes without notice. The "Pro until" check below is the real
  // assertion: a Portal change can give a false failure, never a false pass.
  const cancelCopy = /^cancel (plan|subscription)$/i;
  try {
    await page.getByRole("region", { name: "Active plans" }).getByRole("link").first().click();
    await page.getByRole("link", { name: cancelCopy }).click();
    const confirmCancel = page.getByRole("button", { name: cancelCopy });
    await confirmCancel.waitFor();

    // Wait on the cancel request, not networkidle: goto() below would abort
    // the POST in flight. If it never fires, the cancel didn't happen.
    const cancelSubmitted = page.waitForResponse(
      (r) => r.request().method() === "POST" && /\/subscriptions?\/[^/]+\/cancel\b/.test(r.url()),
      { timeout: 30_000 },
    );
    await Promise.all([cancelSubmitted, confirmCancel.click()]);
  } catch (error) {
    await logPortal(page);
    throw error;
  }

  // Step 3: back to campable, which checks our webhook -> DB -> UI chain.
  // Reload inside the retry because BillingProvider fetches status once on
  // mount and never polls; the webhook can take 30-60s.
  await expect(async () => {
    await page.goto("/");
    await page.locator(".user-menu-trigger").click();
    await page.getByRole("button", { name: "Billing" }).click();
    await expect(page.getByText(/Pro until/i)).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000, intervals: [2_000, 5_000] });
});
