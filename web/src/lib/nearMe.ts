import { Capacitor } from "@capacitor/core";

/**
 * "Near me" searches (FEAT-25). The search's origin is the placeholder
 * `here` everywhere the app keeps or shows it: the page URL, a copied link,
 * search history, labels. The position itself stays in memory, rounded to
 * two decimals (~1 km), and goes out only as the API's `from` ("@lat,lon"),
 * which the server parses without geocoding. A reload or someone else's
 * link has no fix, so the search falls back to a city instead.
 */
export const HERE = "here";

let fix: string | null = null;

export const isHere = (from: string | null | undefined): boolean => from === HERE;

export function setHereFix(lat: number, lon: number): void {
  fix = `@${lat.toFixed(2)},${lon.toFixed(2)}`.replace(/(^@|,)-(0\.00)/g, "$1$2");
}

export const hereFix = (): string | null => fix;

export function clearHereFix(): void {
  fix = null;
}

/** The `from` the API gets: the fix for `here` (undefined without one), else as given. */
export function apiOrigin(from: string | undefined): string | undefined {
  return isHere(from) ? fix ?? undefined : from;
}

export type LocateResult = { ok: true } | { ok: false; reason: "denied" | "unavailable" };

interface GeoPlugin {
  checkPermissions(): Promise<{ location: string }>;
  requestPermissions(): Promise<{ location: string }>;
  getCurrentPosition(opts?: PositionOptions): Promise<{ coords: { latitude: number; longitude: number } }>;
}

interface LocateDeps {
  native: boolean;
  plugin?: GeoPlugin;
  web?: Geolocation;
}

const OPTIONS: PositionOptions = { enableHighAccuracy: false, timeout: 10_000, maximumAge: 300_000 };
// Permission denied, location services off, restricted (parental controls/MDM):
// all fixed only in Settings.
const PLUGIN_DENIED = new Set(["OS-PLUG-GLOC-0003", "OS-PLUG-GLOC-0007", "OS-PLUG-GLOC-0008"]);

async function locateNative(plugin: GeoPlugin): Promise<LocateResult> {
  try {
    let { location } = await plugin.checkPermissions();
    if (location === "prompt" || location === "prompt-with-rationale") {
      ({ location } = await plugin.requestPermissions());
    }
    if (location === "denied") return { ok: false, reason: "denied" };
    const { coords } = await plugin.getCurrentPosition(OPTIONS);
    setHereFix(coords.latitude, coords.longitude);
    return { ok: true };
  } catch (err) {
    const code = (err as { code?: unknown })?.code;
    return { ok: false, reason: typeof code === "string" && PLUGIN_DENIED.has(code) ? "denied" : "unavailable" };
  }
}

function locateWeb(geo: Geolocation | undefined): Promise<LocateResult> {
  if (!geo) return Promise.resolve({ ok: false, reason: "unavailable" });
  return new Promise((resolve) => {
    geo.getCurrentPosition(
      ({ coords }) => {
        setHereFix(coords.latitude, coords.longitude);
        resolve({ ok: true });
      },
      (err) => resolve({ ok: false, reason: err.code === 1 ? "denied" : "unavailable" }),
      OPTIONS,
    );
  });
}

async function defaultDeps(): Promise<LocateDeps> {
  if (Capacitor.isNativePlatform()) {
    const { Geolocation } = await import("@capacitor/geolocation");
    return { native: true, plugin: Geolocation };
  }
  return { native: false, web: typeof navigator !== "undefined" ? navigator.geolocation : undefined };
}

/** Reads the position once, asking for permission only if it hasn't been answered. */
export async function locate(deps?: LocateDeps): Promise<LocateResult> {
  const d = deps ?? (await defaultDeps());
  return d.native && d.plugin ? locateNative(d.plugin) : locateWeb(d.web);
}
