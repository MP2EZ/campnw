import { WatchlistBody } from "../components/WatchPanel";

/** The iOS app's Watchlist tab (FEAT-34): the web sheet's list as a page. */
export default function WatchlistPage() {
  return (
    <div className="watchlist-page">
      <h1 id="watchlist-title" tabIndex={-1}>Watchlist</h1>
      <WatchlistBody active itemHeading="h2" titleId="watchlist-title" />
    </div>
  );
}
