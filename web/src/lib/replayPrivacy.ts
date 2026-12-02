/**
 * Text that web session replays must never record (MAINT-40).
 *
 * Replays mask inputs, but a typed origin address comes back as page text and
 * attributes: the answer headline, the live region, the search bar's "Near …"
 * label and aria-label. posthog-init.js masks every string marked here
 * wherever it appears in a recorded text node or attribute, so the rest of
 * the page stays readable in replays.
 *
 * Mark a value before it renders: the recorder serializes DOM changes in a
 * microtask after React commits, ahead of any effect.
 */
import { KNOWN_BASE_KEYS } from "./bases";

declare global {
  interface Window {
    /** Read by the replay masking in public/posthog-init.js. */
    __campablePersonalText?: string[];
  }
}

// Shorter than this would mask ordinary words across the page.
const MIN_LENGTH = 3;

export function markPersonalText(value: string | null | undefined): void {
  const text = value?.trim();
  if (!text || text.length < MIN_LENGTH) return;
  // The form's home bases are city names anyone could pick, not personal.
  if (KNOWN_BASE_KEYS.includes(text.toLowerCase())) return;
  const list = (window.__campablePersonalText ??= []);
  if (!list.includes(text)) list.push(text);
}
