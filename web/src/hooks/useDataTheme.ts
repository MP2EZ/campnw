import { useSyncExternalStore } from "react";

// The theme actually on <html> (App and main.tsx set it), for code that
// reads theme colours from CSS variables at runtime, like the map's pins
// (item 54).
function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

const read = () => document.documentElement.getAttribute("data-theme") ?? "light";

export function useDataTheme(): string {
  return useSyncExternalStore(subscribe, read, () => "light");
}
