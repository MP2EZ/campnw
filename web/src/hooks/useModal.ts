import { useEffect, useRef, type RefObject } from "react";

// One behaviour for every dialog (item 21), so VoiceOver and keyboard users
// get the same thing everywhere:
// - focus moves in: to [data-autofocus], else the first control;
// - everything outside the dialog is `inert`, so VoiceOver can't wander
//   behind it and taps can't reach the page;
// - Tab and Shift+Tab stay inside, Escape closes (when the dialog can be
//   dismissed);
// - on close, focus goes back to whatever opened it.
// Dialogs stack: the topmost one owns the keyboard, and closing it gives the
// one below back its live state.

const FOCUSABLE =
  'button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const stack: HTMLElement[] = [];

function focusables(el: HTMLElement): HTMLElement[] {
  return [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (n) => !n.closest("[inert]") && n.getAttribute("aria-hidden") !== "true",
  );
}

/** Sets `inert` on everything outside `el`, and lifts it from `el`'s own
 * ancestors (a dialog opened in the same render as another one can sit
 * inside the area that one made inert). Returns how to undo both. */
function inertOutside(el: HTMLElement): { added: HTMLElement[]; lifted: HTMLElement[] } {
  const changed: HTMLElement[] = [];
  const lifted: HTMLElement[] = [];
  let node: HTMLElement | null = el;
  while (node && node.parentElement && node !== document.body) {
    if (node.hasAttribute("inert")) {
      node.removeAttribute("inert");
      lifted.push(node);
    }
    for (const sib of node.parentElement.children) {
      if (sib === node || !(sib instanceof HTMLElement)) continue;
      if (sib.hasAttribute("inert") || sib.tagName === "SCRIPT") continue;
      sib.setAttribute("inert", "");
      changed.push(sib);
    }
    node = node.parentElement;
  }
  return { added: changed, lifted };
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
    const opener = document.activeElement as HTMLElement | null;
    stack.push(el);
    const changed = inertOutside(el);

    const first = el.querySelector<HTMLElement>("[data-autofocus]") ?? focusables(el)[0];
    (first ?? el).focus({ preventScroll: true });

    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== el) return;
      if (e.key === "Escape" && dismissible) {
        e.preventDefault();
        closeRef.current?.();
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
    document.addEventListener("keydown", onKey);

    return () => {
      document.removeEventListener("keydown", onKey);
      const i = stack.lastIndexOf(el);
      if (i !== -1) stack.splice(i, 1);
      for (const n of changed.added) n.removeAttribute("inert");
      for (const n of changed.lifted) if (n.isConnected) n.setAttribute("inert", "");
      if (opener && opener.isConnected && opener !== document.body) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [ref, active, dismissible]);
}
