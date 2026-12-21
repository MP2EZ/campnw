import { useBilling } from "../hooks/useBilling";

/** What deleting the account does to a paid plan, for the delete
 * confirmations. Deletion cancels Stripe at once with no refund, so when we
 * don't know the plan this warns anyway (item 65). */
export function DeletePlanWarning() {
  const { isPro, status, failed } = useBilling();
  if (isPro) return " Pro ends now, and the rest of your paid period isn't refunded.";
  // A failed re-check leaves the last known plan, which may be out of date.
  if (!status || failed) {
    return " If you have Pro, it ends now, and the rest of your paid period isn't refunded.";
  }
  return null;
}
