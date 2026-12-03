import { useEffect, useRef, type RefObject } from "react";

// One behaviour for every dialog (item 21), so VoiceOver and keyboard users
// get the same thing everywhere:
// - focus moves in: to [data-autofocus], else the first control;
// - everything outside the top dialog is `inert`, so VoiceOver can't wander
//   behind it and taps can't reach the page;
// - Tab and Shift+Tab stay inside, Escape closes (when the dialog can be
//   dismissed) and nothing else hears that Escape;
// - on close, focus goes back to whatever opened it.
// Dialogs stack. The inert state is recomputed from the stack on every open
// and close, so dialogs can close in any order without leaving the app dead.

const FOCUSABLE =
  'button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const stack: HTMLElement[] = [];
// Nodes this module made inert, so a recompute only undoes its own.
let inerted: HTMLElement[] = [];

/** True while any dialog is open: global shortcuts stand down. */
export function isModalOpen(): boolean {
  return stack.length > 0;
}

// The element focused before the current one. A dialog whose child takes
// focus at commit (autoFocus) has already moved focus by the time its
// effect runs; this is where focus was before that.
let currentFocus: Element | null = null;
let previousFocus: Element | null = null;
if (typeof document !== "undefined") {
  document.addEventListener(
    "focusin",
    (e) => {
      if (e.target === currentFocus) return;
      previousFocus = currentFocus;
      currentFocus = e.target as Element;
    },
    true,
  );
}

function focusables(el: HTMLElement): HTMLElement[] {
  return [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (n) => !n.closest("[inert]") && n.getAttribute("aria-hidden") !== "true",
  );
}

/** Makes everything outside the top dialog inert, undoing the previous
 * state first. */
function recomputeInert() {
  for (const n of inerted) n.removeAttribute("inert");
  inerted = [];
  const top = stack[stack.length - 1];
  if (!top || !top.isConnected) return;
  let node: HTMLElement = top;
  while (node.parentElement && node !== document.body) {
    for (const sib of node.parentElement.children) {
      if (sib === node || !(sib instanceof HTMLElement)) continue;
      if (sib.hasAttribute("inert") || sib.tagName === "SCRIPT") continue;
      sib.setAttribute("inert", "");
      inerted.push(sib);
    }
    node = node.parentElement;
  }
}

export function useModal(
  ref: RefObject<HTMLElement | null>,
  { onClose, active = true }: { onClose?: () => void; active?: boolean } = {},
) {
  // Latest onClose without re-running the effect (callers pass inline
  // functions; re-running would bounce focus).
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  const dismissible = Boolean(onClose);

  useEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    const focused = document.activeElement;
    const opener = (focused && el.contains(focused) ? previousFocus : focused) as HTMLElement | null;
    stack.push(el);
    recomputeInert();

    if (!el.contains(document.activeElement)) {
      const first = el.querySelector<HTMLElement>("[data-autofocus]") ?? focusables(el)[0];
      (first ?? el).focus({ preventScroll: true });
    }

    // Capture on window: runs before the page's own document listeners, so
    // an Escape that closes this dialog doesn't also close what's behind it.
    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== el) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        if (dismissible) {
          e.preventDefault();
          closeRef.current?.();
        }
      } else if (e.key === "Tab") {
        const all = focusables(el);
        if (all.length === 0) {
          e.preventDefault();
          return;
        }
        const firstEl = all[0];
        const lastEl = all[all.length - 1];
        const current = document.activeElement as HTMLElement | null;
        const inList = current ? all.includes(current) : false;
        if (e.shiftKey && (current === firstEl || !inList)) {
          e.preventDefault();
          lastEl.focus();
        } else if (!e.shiftKey && (current === lastEl || !inList)) {
          e.preventDefault();
          firstEl.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);

    return () => {
      window.removeEventListener("keydown", onKey, true);
      const i = stack.lastIndexOf(el);
      if (i !== -1) stack.splice(i, 1);
      recomputeInert();
      if (opener && opener.isConnected && opener !== document.body && !opener.closest("[inert]")) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [ref, active, dismissible]);
}
