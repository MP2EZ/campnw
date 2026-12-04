import { Capacitor } from "@capacitor/core";
import { supabase } from "./lib/supabase";
import { ApiError } from "./lib/network";
import { apiOrigin } from "./lib/nearMe";

// Native (Capacitor) builds load from capacitor://localhost, so relative
// URLs would resolve against the local bundle. Point them at production.
// Web is unchanged: localhost in dev, same-origin relative in prod.
const API_BASE = Capacitor.isNativePlatform()
  ? "https://campable.co"
  : import.meta.env.DEV
    ? "http://localhost:8000"
    : "";

// ---------------------------------------------------------------------------
// Event tracking
// ---------------------------------------------------------------------------

// PostHog is initialized by the snippet in index.html, which assigns the
// configured instance to window.posthog. Importing the npm package gives you a
// *different*, never-initialized instance: posthog-js guards every public
// method on an internal `__loaded` flag set only inside init(), so calls on the
// module singleton silently no-op. Every access must go through getPosthog().
export interface PostHogInstance {
  capture(event: string, props?: Record<string, unknown>): void;
  identify(distinctId: string, props?: Record<string, unknown>): void;
  reset(): void;
  register(props: Record<string, unknown>): void;
  setPersonProperties(
    set?: Record<string, unknown>,
    setOnce?: Record<string, unknown>,
  ): void;
  captureException(error: unknown, props?: Record<string, unknown>): void;
  get_distinct_id(): string;
  opt_out_capturing?(): void;
  opt_in_capturing?(options?: { captureEventName?: string | false | null }): void;
  has_opted_out_capturing?(): boolean;
  /** Not on the web snippet's stub: undefined until the library loads. */
  get_explicit_consent_status?(): "granted" | "denied" | "pending";
  /** Undefined until flags load (always, on the snippet's stub). */
  isFeatureEnabled?(key: string): boolean | undefined;
  /** Runs when flags load or reload; returns an unsubscribe on the real SDK. */
  onFeatureFlags?(callback: () => void): (() => void) | void;
}

export function getPosthog(): PostHogInstance | undefined {
  return (window as unknown as { posthog?: PostHogInstance }).posthog;
}

export function track(event: string, data: Record<string, string | number>) {
  getPosthog()?.capture(event, data);
}

/**
 * Register super properties that ride on every subsequent event.
 *
 * `platform` matters because PostHog's auto-detected $os/$browser report the
 * Capacitor iOS WebView as plain "iOS / Mobile Safari" — indistinguishable
 * from someone browsing campable.co in Safari. Without it, native app
 * behaviour is silently pooled with mobile web.
 */
export function initAnalytics() {
  const ph = getPosthog();
  if (!ph) return;
  const platform = Capacitor.isNativePlatform() ? "ios_native" : "web";
  ph.register({ platform, app_version: __APP_VERSION__ });
  ph.setPersonProperties(undefined, { first_platform: platform });
}

// ---------------------------------------------------------------------------
// Authenticated fetch — attaches Supabase Bearer token + session cookie
// ---------------------------------------------------------------------------

async function authFetch(url: string, init?: RequestInit): Promise<Response> {
  const authHeaders: Record<string, string> = {};
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.access_token) {
      authHeaders["Authorization"] = `Bearer ${session.access_token}`;
    }
  } catch {
    // Supabase unreachable — proceed without auth
  }
  return fetch(url, {
    ...init,
    credentials: "include", // Keeps campnw_session cookie for anonymous watch migration
    headers: { ...authHeaders, ...(init?.headers as Record<string, string> || {}) },
  });
}

// ---------------------------------------------------------------------------
// Typed fetch helper — eliminates untyped resp.json() calls
// ---------------------------------------------------------------------------

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await authFetch(url, init);
  if (!resp.ok) {
    const body = await resp.json().catch(() => ({}));
    throw new ApiError(
      resp.status,
      (body as { detail?: string }).detail || `Request failed: ${resp.status}`,
    );
  }
  return resp.json() as Promise<T>;
}

// ---------------------------------------------------------------------------
// SSE type guards — runtime checks instead of unsafe `as T` casts
// ---------------------------------------------------------------------------

const isFrame =
  <T extends { type: string }>(tag: T["type"]) =>
  (data: unknown): data is T =>
    typeof data === "object" && data !== null && (data as { type?: unknown }).type === tag;

const isSSEDiagnosis = isFrame<DiagnosisEvent>("diagnosis");
const isSSEParsedParams = isFrame<{ type: "parsed_params"; params: ParsedParams }>("parsed_params");
const isSSESummary = isFrame<{ type: "summary"; text: string }>("summary");
const isSSEProgress = isFrame<{ type: "progress"; checked: number; total: number }>("progress");
const isSSEWarnings = isFrame<{ type: "warnings"; warnings: SearchWarning[] }>("warnings");
const isSSECoverage = isFrame<{
  type: "coverage";
  campgrounds_matched: number;
  campgrounds_checked: number;
}>("coverage");
const isSSENotReleased = isFrame<{ type: "not_released" } & NotReleasedSummary>("not_released");
const isSSEUnavailable = isFrame<{ type: "unavailable"; result: CampgroundResult }>("unavailable");
const isSSETiming = isFrame<{ type: "timing" } & SearchTiming>("timing");

function isCampgroundResult(data: unknown): data is CampgroundResult {
  return typeof data === "object" && data !== null
    && typeof (data as Record<string, unknown>).facility_id === "string"
    && !("type" in (data as Record<string, unknown>));
}

export interface Window {
  campsite_id: string;
  site_name: string;
  loop: string;
  campsite_type: string;
  start_date: string;
  end_date: string;
  nights: number;
  max_people: number;
  /** False when max_people is a provider placeholder: show no capacity. */
  max_people_known?: boolean;
  is_fcfs: boolean;
  booking_url: string | null;
  // Site fit; null = the booking system doesn't say (never "doesn't fit").
  // fits_rv true with max_rv_ft null means RVs fit but no length is listed.
  fits_tent: boolean | null;
  fits_van: boolean | null;
  fits_rv: boolean | null;
  max_rv_ft: number | null;
  hookups: boolean | null;
  walk_in: boolean | null;
}

export interface CampgroundResult {
  facility_id: string;
  name: string;
  state: string;
  region?: string;
  booking_system: string;
  latitude: number;
  longitude: number;
  total_available_sites: number;
  fcfs_sites: number;
  tags: string[];
  vibe?: string;
  elevator_pitch?: string;
  description_rewrite?: string;
  best_for?: string;
  estimated_drive_minutes: number | null;
  /** Only reachable by boat; drive time is omitted and the card says so. */
  boat_in?: boolean;
  availability_url: string | null;
  windows: Window[];
  error: string | null;
  weather_temp_high_f?: number;
  weather_temp_low_f?: number;
  weather_precip_pct?: number;
  image_urls?: string[];
  image_attribution?: string;
  /** Requested nights not yet released for booking, and when the first opens. */
  not_released_nights?: number;
  releases_on?: string | null;
  /** Which nights: consecutive runs; night N of a run opens on releases_on + N days. */
  not_released_ranges?: NotReleasedRange[];
  /** Nights nothing can be reserved online: closed, first-come only, or no data. Not "full". */
  closed_ranges?: { start: string; end: string }[];
}

export interface NotReleasedRange {
  /** First and last night, YYYY-MM-DD. */
  start: string;
  end: string;
  /** When `start` opens for booking; null when the booking system has no rule. */
  releases_on: string | null;
}

/**
 * Checked campgrounds with requested nights not yet released for booking —
 * including those with no availability, which aren't in `results` — and the
 * span of release dates (YYYY-MM-DD) from their first to last such night.
 */
export interface NotReleasedSummary {
  not_released_campgrounds: number;
  releases_on_earliest: string | null;
  releases_on_latest: string | null;
}

export interface SearchWarning {
  kind: string;
  count: number;
  source: string;
  message: string;
}

/** One booking system's part of a search, from the stream's last frame. */
export interface SourceTiming {
  checked: number;
  /** When its last campground finished, in ms from the server's search start. */
  done_ms: number;
  timeouts: number;
  /** Cut by the deadline but still being checked in the background (Oregon). */
  pending?: number;
  errors: number;
}

export interface SearchTiming {
  sources: Record<string, SourceTiming>;
  first_result_ms: number | null;
  total_ms: number;
}

export interface Diagnosis {
  registry_matches: number;
  distance_filtered: number;
  checked_for_availability: number;
  binding_constraint: string;
  explanation: string;
}

export interface DateSuggestion {
  start_date: string;
  end_date: string;
  campgrounds_with_availability: number;
  reason: string;
}

export interface ActionChip {
  action: string;
  label: string;
  params: Record<string, unknown>;
}

export interface SearchResponse extends Partial<NotReleasedSummary> {
  campgrounds_checked: number;
  /**
   * Campgrounds that passed every registry, tag and distance filter — the
   * pool the `limit` cap selects from. `matched > checked` means the search
   * was capped. Optional because a streaming search only learns it at the end.
   */
  campgrounds_matched?: number;
  /** Stream only: how many this search will check, from its progress frames. */
  campgrounds_planned?: number;
  campgrounds_with_availability: number;
  results: CampgroundResult[];
  /**
   * Checked campgrounds with nothing to book (full, or not released yet),
   * from the stream's `unavailable` frames. Results v2 lists them (D4).
   */
  unavailable?: CampgroundResult[];
  warnings: SearchWarning[];
  diagnosis?: Diagnosis;
  date_suggestions?: DateSuggestion[];
  action_chips?: ActionChip[];
}

export interface SearchParams {
  start_date: string;
  end_date: string;
  q?: string;
  state?: string;
  nights?: number;
  days_of_week?: string;
  tags?: string;
  name?: string;
  source?: string;
  from_location?: string;
  max_drive?: number;
  mode?: string;
  no_groups?: boolean;
  include_fcfs?: boolean;
  limit?: number;
  /**
   * Who's going. The API drops windows at sites known not to fit;
   * sites with no type or capacity data always stay.
   */
  people?: number;
  equipment?: string;
  /** Feet, trailers only. */
  rig_length?: number;
}

const EQUIPMENT = new Set(["tent", "van", "trailer"]);

/**
 * Add the `who` filter to a search query. Values the API would reject (a
 * hand-edited URL) are left out rather than failing the search.
 */
function setWho(query: URLSearchParams, params: SearchParams): void {
  const inRange = (n: number | undefined, max: number) =>
    n !== undefined && Number.isInteger(n) && n >= 1 && n <= max;
  if (inRange(params.people, 50)) query.set("people", String(params.people));
  if (!params.equipment || !EQUIPMENT.has(params.equipment)) return;
  query.set("equipment", params.equipment);
  if (params.equipment === "trailer" && inRange(params.rig_length, 100)) {
    query.set("rig_length", String(params.rig_length));
  }
}

/** A registry campground, as `/api/campgrounds` lists it (trimmed to what the UI reads). */
export interface CampgroundMatch {
  facility_id: string;
  name: string;
  booking_system: string;
  state: string;
  region: string;
  drive_minutes_from_base: number | null;
}

/** Campgrounds whose name contains `name`, for the search bar's typeahead. */
export async function findCampgrounds(name: string, signal?: AbortSignal): Promise<CampgroundMatch[]> {
  const query = new URLSearchParams({ name, limit: "8" });
  return fetchJson<CampgroundMatch[]>(`${API_BASE}/api/campgrounds?${query}`, { signal });
}

// ---------------------------------------------------------------------------
// Streaming search (SSE)
// ---------------------------------------------------------------------------

export interface DiagnosisEvent {
  type: "diagnosis";
  diagnosis: Diagnosis | null;
  date_suggestions: DateSuggestion[];
  action_chips: ActionChip[];
}

export interface ParsedParams {
  start_date: string;
  end_date: string;
  state?: string | null;
  nights?: number;
  tags?: string | null;
  from_location?: string | null;
  max_drive?: number | null;
  name?: string | null;
  days_of_week?: string | null;
}

/**
 * How long the stream may go without a byte before the search is abandoned.
 * Every checked campground sends a frame, so this only trips when the server
 * has stalled (prod saw ~85 s gaps in a slow Oregon search that did finish).
 */
export const STREAM_IDLE_MS = 120_000;
const STREAM_STALLED = "The search stopped responding, so some campgrounds weren’t checked.";
const STREAM_CUT_OFF = "The search was cut off, so some campgrounds weren’t checked.";

/**
 * Stream a search. Always ends in exactly one of onDone (the server sent
 * [DONE]) or onError (it failed, went quiet for STREAM_IDLE_MS, or closed
 * early), except when `signal` aborts it: the caller started that.
 */
export async function searchCampsitesStream(
  params: SearchParams,
  onResult: (result: CampgroundResult) => void,
  onDone: () => void,
  onError: (err: Error) => void,
  onDiagnosis?: (event: DiagnosisEvent) => void,
  signal?: AbortSignal,
  onParsed?: (params: ParsedParams) => void,
  onSummary?: (text: string) => void,
  onProgress?: (checked: number, total: number) => void,
  onWarnings?: (warnings: SearchWarning[]) => void,
  onCoverage?: (matched: number, checked: number) => void,
  onNotReleased?: (summary: NotReleasedSummary) => void,
  onUnavailable?: (result: CampgroundResult) => void,
  onTiming?: (timing: SearchTiming) => void,
): Promise<void> {
  const query = new URLSearchParams();
  if (params.q) {
    query.set("q", params.q);
  }
  if (params.start_date) query.set("start_date", params.start_date);
  if (params.end_date) query.set("end_date", params.end_date);
  if (params.state) query.set("state", params.state);
  if (params.nights) query.set("nights", String(params.nights));
  if (params.days_of_week) query.set("days_of_week", params.days_of_week);
  if (params.tags) query.set("tags", params.tags);
  if (params.name) query.set("name", params.name);
  if (params.source) query.set("source", params.source);
  const from = apiOrigin(params.from_location);
  if (from) query.set("from", from);
  if (params.max_drive) query.set("max_drive", String(params.max_drive));
  if (params.mode) query.set("mode", params.mode);
  if (params.no_groups) query.set("no_groups", "true");
  if (params.include_fcfs) query.set("include_fcfs", "true");
  if (params.limit) query.set("limit", String(params.limit));
  setWho(query, params);

  try {
    const resp = await authFetch(`${API_BASE}/api/search/stream?${query}`, { signal });
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({}));
      throw new ApiError(
        resp.status,
        (body as { detail?: string }).detail ||
          (resp.status >= 500
            ? "Search is having trouble right now. Try again in a minute."
            : "Couldn't run that search."),
      );
    }

    const reader = resp.body?.getReader();
    if (!reader) throw new Error("No response body");

    const decoder = new TextDecoder();
    let buffer = "";
    // Cancelling the reader ends a pending read() as done, so a stalled
    // server can't hold the search in "Checking…" forever.
    let stalled = false;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(idle);
      idle = setTimeout(() => {
        stalled = true;
        reader.cancel().catch(() => {});
      }, STREAM_IDLE_MS);
    };

    try {
      arm();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        arm();

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          if (line.startsWith("data: ")) {
            const data = line.slice(6).trim();
            if (data === "[DONE]") {
              clearTimeout(idle);
              onDone();
              return;
            }
            try {
              const parsed: unknown = JSON.parse(data);
              if (isSSEParsedParams(parsed) && onParsed) {
                onParsed(parsed.params);
              } else if (isSSEProgress(parsed) && onProgress) {
                onProgress(parsed.checked, parsed.total);
              } else if (isSSESummary(parsed) && onSummary) {
                onSummary(parsed.text);
              } else if (isSSEWarnings(parsed) && onWarnings) {
                onWarnings(parsed.warnings);
              } else if (isSSECoverage(parsed) && onCoverage) {
                onCoverage(parsed.campgrounds_matched, parsed.campgrounds_checked);
              } else if (isSSENotReleased(parsed) && onNotReleased) {
                onNotReleased({
                  not_released_campgrounds: parsed.not_released_campgrounds,
                  releases_on_earliest: parsed.releases_on_earliest,
                  releases_on_latest: parsed.releases_on_latest,
                });
              } else if (isSSEUnavailable(parsed)) {
                onUnavailable?.(parsed.result);
              } else if (isSSETiming(parsed)) {
                onTiming?.({
                  sources: parsed.sources,
                  first_result_ms: parsed.first_result_ms,
                  total_ms: parsed.total_ms,
                });
              } else if (isSSEDiagnosis(parsed) && onDiagnosis) {
                onDiagnosis(parsed);
              } else if (isCampgroundResult(parsed)) {
                onResult(parsed);
              }
            } catch {
              // skip malformed lines
            }
          }
        }
      }
    } finally {
      clearTimeout(idle);
    }
    if (signal?.aborted) return;
    // The server always ends with [DONE]; without it the search is partial.
    throw new Error(stalled ? STREAM_STALLED : STREAM_CUT_OFF);
  } catch (e) {
    if (signal?.aborted || (e instanceof DOMException && e.name === "AbortError")) return;
    onError(e instanceof Error ? e : new Error("Stream failed"));
  }
}

// ---------------------------------------------------------------------------
// Watches
// ---------------------------------------------------------------------------

export interface WatchData {
  id: number;
  facility_id: string;
  name: string;
  start_date: string;
  end_date: string;
  min_nights: number;
  days_of_week: number[] | null;
  notify_topic: string;
  notification_channel: string;
  enabled: boolean;
  created_at: string;
  watch_type?: string;
  search_params?: Record<string, unknown> | null;
  /** Last night has passed (Pacific); the poller no longer checks it. */
  expired?: boolean;
  min_people?: number | null;
  equipment?: string | null;
  rig_length?: number | null;
  site_types?: string[] | null;
  /** Release reminders: the day the stay opens for booking. */
  releases_on?: string | null;
}

// ---------------------------------------------------------------------------
// Trips
// ---------------------------------------------------------------------------

export interface TripCampground {
  id: number;
  facility_id: string;
  source: string;
  name: string;
  sort_order: number;
  notes: string;
  added_at: string;
}

export interface TripData {
  id: number;
  name: string;
  start_date: string;
  end_date: string;
  notes: string;
  created_at: string;
  updated_at: string;
  campground_count?: number;
  campgrounds?: TripCampground[];
}

// ---------------------------------------------------------------------------
// Sharing
// ---------------------------------------------------------------------------

export async function createShareLink(
  params: { watch_id?: number; trip_id?: number },
): Promise<{ uuid: string; expires_at: string }> {
  let resp: Response;
  try {
    resp = await authFetch(`${API_BASE}/api/shares`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    });
  } catch {
    // The WebView's own text for this is "Load failed".
    throw new Error("Couldn't reach Campable. Check your connection and try again.");
  }
  // Without this a 401 or 5xx came back as { uuid: undefined } and the
  // button copied /shared/undefined (item 18).
  if (resp.status === 401) throw new Error("Sign in again to share.");
  if (!resp.ok) throw new Error("Couldn't create a share link.");
  return resp.json();
}

export interface SharedWatch {
  name: string;
  facility_id: string;
  start_date: string;
  end_date: string;
  min_nights: number;
}

export interface SharedTrip {
  name: string;
  start_date: string;
  end_date: string;
  campgrounds: { facility_id: string; source: string; name: string }[];
}

export interface SharedLinkPayload {
  uuid: string;
  type: "watch" | "trip" | null;
  watch?: SharedWatch;
  trip?: SharedTrip;
}

/** Distinguishes a dead link (revoked/expired/missing) from a transport error. */
export class ShareUnavailableError extends Error {
  // Plain field, not a parameter property — tsconfig sets erasableSyntaxOnly.
  readonly kind: "not_found" | "gone" | "rate_limited";

  constructor(kind: "not_found" | "gone" | "rate_limited") {
    super(kind);
    this.kind = kind;
  }
}

/**
 * Fetch a shared watch or trip. Public — no auth, so plain fetch rather than
 * authFetch: a recipient is by definition not signed in yet.
 */
export async function getSharedLink(uuid: string): Promise<SharedLinkPayload> {
  const resp = await fetch(`${API_BASE}/api/shared/${encodeURIComponent(uuid)}`);
  if (resp.status === 404) throw new ShareUnavailableError("not_found");
  if (resp.status === 410) throw new ShareUnavailableError("gone");
  if (resp.status === 429) throw new ShareUnavailableError("rate_limited");
  if (!resp.ok) throw new Error(`Share lookup failed (${resp.status})`);
  return resp.json();
}

export async function revokeShareLink(uuid: string): Promise<void> {
  await authFetch(`${API_BASE}/api/shares/${uuid}`, {
    method: "DELETE",
  });
}

// ---------------------------------------------------------------------------
// Watches
// ---------------------------------------------------------------------------

export interface CreateWatchParams {
  facility_id?: string;
  name?: string;
  start_date: string;
  end_date: string;
  min_nights?: number;
  days_of_week?: number[];
  notification_channel?: string;
  /** "release": a reminder on release day that then becomes a watch. */
  watch_type?: "single" | "template" | "release";
  search_params?: Record<string, unknown>;
  /** Release reminders only: the day the stay's first night opens. */
  releases_on?: string;
  /** Site filters; unset = any site. Unknown fit never suppresses an alert. */
  min_people?: number;
  equipment?: "tent" | "van" | "trailer";
  /** Feet; trailers only. */
  rig_length?: number;
  site_types?: ("hookups" | "walk_in")[];
}


// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export interface UserData {
  id: number;
  email: string;
  display_name: string;
  home_base: string;
  default_state: string;
  default_nights: number;
  default_from: string;
  recommendations_enabled: boolean;
  preferred_tags: string[];
  onboarding_complete: boolean;
  /** "" until a choice is recorded (item 14). */
  analytics_consent: "" | "granted" | "denied" | "pending";
}

export interface Recommendation {
  facility_id: string;
  name: string;
  booking_system: string;
  state: string;
  tags: string[];
  vibe: string;
  reason: string;
}

/** null when signed out (401, the only status /me uses for it). Anything
 * else throws, so a deploy's 5xx, a 429, a proxy's 403 or a dropped
 * connection doesn't read as a sign-out (item 19). */
export async function getMe(): Promise<UserData | null> {
  const resp = await authFetch(`${API_BASE}/api/auth/me`);
  if (resp.status === 401) return null;
  if (!resp.ok) throw new ApiError(resp.status, `Request failed: ${resp.status}`);
  const data = await resp.json();
  return data.user;
}

export async function updateProfile(
  updates: Partial<Omit<UserData, "id" | "email">>
): Promise<UserData> {
  const resp = await authFetch(`${API_BASE}/api/auth/me`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(updates),
  });
  if (!resp.ok) throw new Error(`Update failed: ${resp.status}`);
  const data = await resp.json();
  return data.user;
}

export async function deleteAccount(): Promise<void> {
  const resp = await authFetch(`${API_BASE}/api/auth/me`, { method: "DELETE" });
  if (!resp.ok) {
    const data = await resp.json().catch(() => ({}));
    throw new Error(
      (data as { detail?: string }).detail || `Delete failed: ${resp.status}`,
    );
  }
}

export async function exportData(): Promise<object> {
  return fetchJson<object>(`${API_BASE}/api/auth/export`);
}

export async function saveSearchHistory(
  params: SearchParams,
  resultCount: number
): Promise<void> {
  // Fire-and-forget — don't await or handle errors
  authFetch(`${API_BASE}/api/search-history`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ params, result_count: resultCount }),
  }).catch(() => {});
}

export async function getRecommendations(): Promise<Recommendation[]> {
  try {
    const resp = await authFetch(`${API_BASE}/api/recommendations`);
    if (!resp.ok) return [];
    return resp.json();
  } catch {
    return [];
  }
}

export async function getWatches(): Promise<WatchData[]> {
  return fetchJson<WatchData[]>(`${API_BASE}/api/watches`);
}

interface LimitDetail {
  limit: number;
  current: number;
  upgrade_url: string;
}

/** Base for the 402 "free-tier cap reached" errors; the UI shows <UpgradeModal>. */
class LimitError extends Error {
  limit: number;
  current: number;
  upgradeUrl: string;
  constructor(message: string, name: string, detail: LimitDetail) {
    super(message);
    this.name = name;
    this.limit = detail.limit;
    this.current = detail.current;
    this.upgradeUrl = detail.upgrade_url;
  }
}

/** Thrown when POST /api/watches returns 402 (free-tier watch cap). */
export class WatchLimitError extends LimitError {
  constructor(detail: LimitDetail) {
    super("watch_limit_reached", "WatchLimitError", detail);
  }
}

/** Thrown when the planner returns 402 (monthly trip-planner session budget used). */
export class PlannerLimitError extends LimitError {
  constructor(detail: LimitDetail) {
    super("planner_session_limit_reached", "PlannerLimitError", detail);
  }
}

/** The limit detail from a 402 body, when its `error` is `code`. */
async function readLimitDetail(resp: Response, code: string): Promise<LimitDetail | null> {
  const body = await resp.json().catch(() => null) as
    | { detail?: LimitDetail & { error?: string } }
    | null;
  return body?.detail?.error === code ? body.detail : null;
}

/**
 * A watch the API refused with a reason, e.g. a release reminder's
 * "already_released", "releases_on_invalid" or "releases_on_required".
 */
export class WatchRejectedError extends Error {
  code: string;
  constructor(code: string) {
    super(`Failed to create watch: 422 ${code}`);
    this.name = "WatchRejectedError";
    this.code = code;
  }
}

export async function createWatch(
  params: CreateWatchParams
): Promise<WatchData> {
  const resp = await authFetch(`${API_BASE}/api/watches`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (resp.status === 402) {
    const detail = await readLimitDetail(resp, "watch_limit_reached");
    if (detail) throw new WatchLimitError(detail);
  }
  if (resp.status === 422) {
    const body = await resp.json().catch(() => null) as { detail?: { error?: unknown } } | null;
    const code = body?.detail?.error;
    if (typeof code === "string") throw new WatchRejectedError(code);
  }
  if (!resp.ok) throw new Error(`Failed to create watch: ${resp.status}`);
  return resp.json();
}

/** The watch routes answer a miss (gone, or not yours) with HTTP 200
 * {"ok": false}: a failure, never a delete or a pause. */
async function watchResult<T extends object>(resp: Response, what: string): Promise<T> {
  if (!resp.ok) throw new Error(`Failed to ${what}: ${resp.status}`);
  const body = (await resp.json()) as { ok?: boolean; error?: string } & T;
  if (body.ok === false) throw new Error(body.error || `Failed to ${what}`);
  return body;
}

export async function deleteWatch(watchId: number): Promise<void> {
  const resp = await authFetch(`${API_BASE}/api/watches/${watchId}`, {
    method: "DELETE",
  });
  await watchResult(resp, "delete watch");
}

export async function toggleWatch(
  watchId: number
): Promise<{ enabled: boolean }> {
  const resp = await authFetch(`${API_BASE}/api/watches/${watchId}/toggle`, {
    method: "PATCH",
  });
  const { enabled } = await watchResult<{ enabled: boolean }>(resp, "toggle watch");
  return { enabled };
}

// ---------------------------------------------------------------------------
// Trip CRUD
// ---------------------------------------------------------------------------

export async function getTrips(): Promise<TripData[]> {
  return fetchJson<TripData[]>(`${API_BASE}/api/trips`);
}

export async function createTrip(
  name: string,
  opts: { start_date?: string; end_date?: string; notes?: string } = {},
): Promise<TripData> {
  const resp = await authFetch(`${API_BASE}/api/trips`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, ...opts }),
  });
  return resp.json();
}

export async function getTrip(tripId: number): Promise<TripData> {
  return fetchJson<TripData>(`${API_BASE}/api/trips/${tripId}`);
}

export async function updateTrip(
  tripId: number,
  updates: Partial<Pick<TripData, "name" | "start_date" | "end_date" | "notes">>,
): Promise<TripData> {
  const resp = await authFetch(`${API_BASE}/api/trips/${tripId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(updates),
  });
  return resp.json();
}

export async function deleteTrip(tripId: number): Promise<void> {
  await authFetch(`${API_BASE}/api/trips/${tripId}`, {
    method: "DELETE",
  });
}

export async function addCampgroundToTrip(
  tripId: number,
  facilityId: string,
  source: string = "recgov",
  name: string = "",
): Promise<TripCampground> {
  const resp = await authFetch(`${API_BASE}/api/trips/${tripId}/campgrounds`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ facility_id: facilityId, source, name }),
  });
  return resp.json();
}

export async function removeCampgroundFromTrip(
  tripId: number,
  facilityId: string,
  source: string = "recgov",
): Promise<void> {
  await authFetch(`${API_BASE}/api/trips/${tripId}/campgrounds/${facilityId}?source=${source}`, {
    method: "DELETE",
  });
}

// ---------------------------------------------------------------------------
// Web Push
// ---------------------------------------------------------------------------

export async function getVapidKey(): Promise<string> {
  const resp = await authFetch(`${API_BASE}/api/push/vapid-key`);
  if (!resp.ok) return "";
  const data = await resp.json() as { public_key?: string };
  return data.public_key || "";
}

export async function subscribePush(
  endpoint: string,
  p256dh: string,
  auth: string
): Promise<void> {
  await authFetch(`${API_BASE}/api/push/subscribe`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint, p256dh, auth }),
  });
}

export async function unsubscribePush(endpoint: string): Promise<void> {
  await authFetch(`${API_BASE}/api/push/subscribe`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint }),
  });
}

/** Register this phone's APNs token for the signed-in user. Throws on
 * failure so the caller can say alerts aren't set up. */
export async function registerDeviceToken(token: string): Promise<void> {
  const resp = await authFetch(`${API_BASE}/api/push/device-token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, platform: "ios" }),
  });
  if (!resp.ok) throw new Error(`device token registration failed (${resp.status})`);
}

/** Stop this phone receiving alerts. Needs only the token. */
export async function deleteDeviceToken(token: string): Promise<void> {
  await authFetch(`${API_BASE}/api/push/device-token`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  });
}

// ---------------------------------------------------------------------------
// Trip Planner / Chat
// ---------------------------------------------------------------------------

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ToolCall {
  name: string;
  input: Record<string, unknown>;
  result_summary?: string;
}

export async function planChatStream(
  messages: ChatMessage[],
  onText: (chunk: string) => void,
  onToolStart: (name: string) => void,
  onToolResult: (name: string, summary: string) => void,
  onDone: (fullContent: string, toolCalls: ToolCall[]) => void,
  onError: (err: Error) => void,
  // Issued by the server on the first turn; later turns send it back so they
  // don't count as new conversations against the monthly cap.
  conversationId?: string | null,
  onConversation?: (id: string) => void,
): Promise<void> {
  try {
    const resp = await authFetch(`${API_BASE}/api/plan/chat/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        conversationId ? { messages, conversation_id: conversationId } : { messages },
      ),
    });
    if (!resp.ok) {
      if (resp.status === 402) {
        const detail = await readLimitDetail(resp, "planner_session_limit_reached");
        if (detail) throw new PlannerLimitError(detail);
      }
      const data = await resp.json().catch(() => ({}));
      throw new Error(
        (data as { detail?: string }).detail || `Chat failed: ${resp.status}`,
      );
    }

    const issued = resp.headers?.get("X-Plan-Conversation");
    if (issued) onConversation?.(issued);

    const reader = resp.body?.getReader();
    if (!reader) throw new Error("No response body");

    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const data = line.slice(6).trim();
        if (data === "[DONE]") return;

        try {
          const event = JSON.parse(data);
          if (event.type === "text") {
            onText(event.content);
          } else if (event.type === "tool_start") {
            onToolStart(event.name);
          } else if (event.type === "tool_result") {
            onToolResult(event.name, event.summary);
          } else if (event.type === "done") {
            onDone(event.content, event.tool_calls || []);
            return;
          }
        } catch {
          // skip malformed events
        }
      }
    }
    // Stream ended without done event
    onDone("", []);
  } catch (e) {
    onError(e instanceof Error ? e : new Error("Stream failed"));
  }
}

// ---------------------------------------------------------------------------
// Poll status
// ---------------------------------------------------------------------------

export interface RecentNotification {
  watch_name: string;
  channel: string;
  status: string;
  changes_count: number;
  sent_at: string;
}

export interface PollStatus {
  last_poll: string | null;
  next_poll: string | null;
  active_watches: number;
  last_changes: number;
  last_errors: number;
  recent_notifications: RecentNotification[];
}

export async function getPollStatus(): Promise<PollStatus | null> {
  const resp = await authFetch(`${API_BASE}/api/poll-status`);
  if (!resp.ok) return null;
  return resp.json() as Promise<PollStatus>;
}

// ---------------------------------------------------------------------------
// Billing
// ---------------------------------------------------------------------------

export interface BillingStatus {
  subscription_status: "free" | "pro";
  subscription_expires_at: string;
  has_stripe_customer: boolean;
  is_pro: boolean;
  watch_limit: number | null;
  planner_session_limit: number;
  configured: boolean;
}

export async function getBillingStatus(): Promise<BillingStatus> {
  return fetchJson<BillingStatus>(`${API_BASE}/api/billing/status`);
}

/**
 * Start a Stripe Checkout Session and return the redirect URL. Caller
 * is expected to navigate to the URL via window.location to leave the
 * SPA (Stripe Checkout cannot be embedded).
 */
export async function startCheckout(): Promise<string> {
  const resp = await authFetch(`${API_BASE}/api/billing/checkout`, {
    method: "POST",
  });
  if (!resp.ok) {
    const body = await resp.json().catch(() => ({})) as { detail?: string };
    throw new Error(body.detail || `Checkout failed: ${resp.status}`);
  }
  const { url } = await resp.json() as { url: string };
  return url;
}

export async function openBillingPortal(): Promise<string> {
  const resp = await authFetch(`${API_BASE}/api/billing/portal`, {
    method: "POST",
  });
  if (!resp.ok) {
    const body = await resp.json().catch(() => ({})) as { detail?: string };
    throw new Error(body.detail || `Portal failed: ${resp.status}`);
  }
  const { url } = await resp.json() as { url: string };
  return url;
}
