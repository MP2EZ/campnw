import "./results.css";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { SearchParams } from "../api";
import type { SearchMode } from "../hooks/useSearch";
import { useSearchContext } from "../contexts/SearchContext";
import { AnswerHeader } from "./AnswerHeader";
import { DateChips } from "./DateChips";
import { DriveBands } from "./DriveBands";
import { FullGroup } from "./FullGroup";
import { todayIso } from "../lib/dates";
import { fullGroupTitle } from "./candidates";
import { QuickPicks } from "./QuickPicks";
import { ZeroResults } from "./ZeroResults";
import { ResultsNotices } from "./ResultsNotices";
import { answerSentence, searchedAgo } from "./answer";
import { groupByDriveBand } from "./bands";
import { MapSheet } from "./MapSheet";
import { useMediaQuery } from "./media";
import { createSelectionStore, SelectionContext } from "./selection";
import { WatchSheet, type WatchFrom } from "./WatchSheet";
import { WatchContext, type OpenWatch, type SheetMode } from "./watchContext";
import { remindStays, watchStays } from "./watch";
import type { CampgroundResult } from "../api";
import { scrollBehavior } from "../lib/theme";

// Leaflet comes with this chunk: beside the list when it's wide enough, else
// in MapSheet once it's opened.
const ResultsMap = lazy(() => import("./ResultsMap"));
export const SPLIT_QUERY = "(min-width: 1024px)";

interface Props {
  maxResults: number;
  onCheckRest: (limit: number) => void;
  /** When the last search finished, for "searched 5 min ago". */
  completedAt: number | null;
  onSearch: (params: SearchParams, mode: SearchMode) => void;
  searchId?: string;
  /** The search ended in an error before it finished. */
  failed?: boolean;
  /** Open sign-in (the Watch sheet's signed-out path). */
  onSignIn?: () => void;
}

// A clock that ticks every 30s, so the "searched … ago" label stays current.
const TICK = 30_000;
const subscribeClock = (cb: () => void) => {
  const id = setInterval(cb, TICK);
  return () => clearInterval(id);
};
const readClock = () => Math.floor(Date.now() / TICK) * TICK;

/**
 * Stand-ins for cards until the first open place arrives. They sit in the list
 * column under the answer, so nothing above them (or the map) moves when they go.
 */
function CardPlaceholders() {
  return (
    <div className="results-skeleton" aria-hidden="true">
      {[0, 1].map((i) => (
        <div key={i} className="skeleton-card">
          <div className="skeleton-line skeleton-title" />
          <div className="skeleton-line skeleton-summary" />
        </div>
      ))}
    </div>
  );
}

/**
 * Results v2: the answer, then the notices that qualify it, then
 * places. App mounts it once a search has results.
 */
export default function ResultsPage({ maxResults, onCheckRest, completedAt, onSearch, searchId, failed, onSignIn }: Props) {
  const { results, loading, searchParams, filteredResults } = useSearchContext();
  const now = useSyncExternalStore(subscribeClock, readClock);
  const split = useMediaQuery(SPLIT_QUERY);
  const [selection] = useState(createSelectionStore);
  // Memoised: a new array would rebuild every pin (and drop the selection).
  const mapPlaces = useMemo(() => !results ? [] : [
    ...groupByDriveBand(filteredResults.filter((r) => r.total_available_sites > 0)).flatMap((b) => b.results),
    ...(results.unavailable ?? []),
  ], [results, filteredResults]);
  // A quick pick: open its band, then move to its card (n re-runs a repeat pick).
  const [pick, setPick] = useState<{ id: string; n: number } | null>(null);
  const [watching, setWatching] = useState<
    { place: CampgroundResult; initial?: string; from: WatchFrom; mode: SheetMode } | null
  >(null);
  const openWatch = useCallback<OpenWatch>(
    (place, initial, from, mode = "watch") => setWatching({ place, initial, from, mode }), [],
  );
  useEffect(() => {
    if (!pick) return;
    const name = document.getElementById(`rv2-card-${pick.id}`);
    name?.closest("article")?.scrollIntoView?.({ behavior: scrollBehavior(), block: "start" });
    name?.focus({ preventScroll: true });
  }, [pick]);
  if (!results) return null;

  const cards = filteredResults.filter((r) => r.total_available_sites > 0);
  const unavailable = results.unavailable ?? [];
  const zero = !loading && !failed && cards.length === 0;
  const sentence = answerSentence({
    params: searchParams,
    open: cards.length,
    checked: results.campgrounds_checked,
    notReleased: results.not_released_campgrounds ?? 0,
    loading,
    failed,
    pending: (results.warnings ?? []).reduce((n, w) => n + (w.kind === "pending" ? w.count : 0), 0),
  });

  const page = (
    <section className="results results-v2" aria-labelledby="rv2-answer">
      <AnswerHeader
        sentence={sentence}
        searched={!loading && completedAt ? searchedAgo(completedAt, Math.max(now, completedAt)) : null}
        full={loading ? 0 : unavailable.length}
        fullTitle={fullGroupTitle(unavailable, searchParams)}
        coverage={{
          checked: results.campgrounds_checked,
          matched: results.campgrounds_matched,
          planned: results.campgrounds_planned,
          limit: maxResults,
          withAvailability: cards.length,
          nearby: !!searchParams?.from_location,
          driveLimit: !!searchParams?.max_drive,
          loading,
          onCheckRest,
        }}
      />
      <DateChips params={searchParams} onSearch={onSearch} />
      <ResultsNotices results={results} withNotReleased={!zero}
        onCheckAgain={!loading && searchParams
          ? () => onSearch(searchParams, searchParams.mode === "exact" ? "exact" : "find")
          : undefined} />
      {!loading && (
        <QuickPicks results={cards} params={searchParams}
          onPick={(id) => setPick((p) => ({ id, n: (p?.n ?? 0) + 1 }))} />
      )}
      <DriveBands results={cards} params={searchParams} reveal={pick?.id} />
      {loading && cards.length === 0 && <CardPlaceholders />}
      {/* Held until the stream ends: mid-search "nothing to book" is a premature
          verdict, and open cards arriving above it kept pushing it down. */}
      {zero ? (
        <ZeroResults results={results} places={unavailable} params={searchParams} onSearch={onSearch}
          searchId={searchId} />
      ) : !loading && (
        <FullGroup places={unavailable} params={searchParams} />
      )}
    </section>
  );
  // A pin opens its card's band, scrolls to it and moves focus there, like a quick pick.
  const onPin = (id: string) => {
    selection.select(id, "map");
    setPick((p) => ({ id, n: (p?.n ?? 0) + 1 }));
  };

  return (
    <SelectionContext.Provider value={selection}>
      <WatchContext.Provider value={openWatch}>
        <div className={split ? "rv2-split rv2-split--map" : "rv2-split"}>
          {page}
          {!split && <MapSheet places={mapPlaces} searchKey={searchParams} selection={selection} onSelect={onPin} />}
          {split && (
            <aside className="rv2-map-aside" aria-labelledby="rv2-map-h">
              <h2 id="rv2-map-h" className="sr-only">Map of results</h2>
              <p className="sr-only">The list has the same places.</p>
              <Suspense fallback={<div className="rv2-map-loading" />}>
                <ResultsMap places={mapPlaces} searchKey={searchParams} selection={selection} onSelect={onPin} />
              </Suspense>
            </aside>
          )}
        </div>
        {watching && (
          <WatchSheet place={watching.place} params={searchParams} mode={watching.mode}
            stays={watching.mode === "remind" ? remindStays(watching.place, searchParams, todayIso())
              : watchStays(watching.place, searchParams)}
            initial={watching.initial} from={watching.from} onClose={() => setWatching(null)} onSignIn={onSignIn} />
        )}
      </WatchContext.Provider>
    </SelectionContext.Provider>
  );
}
