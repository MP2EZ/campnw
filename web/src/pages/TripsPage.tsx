import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet-async";
import { Link } from "react-router-dom";
import { getTrips, createTrip, deleteTrip, track } from "../api";
import type { TripData } from "../api";
import { useAuth } from "../hooks/useAuth";
import { requestSignIn } from "../lib/signIn";
import { friendlyError, onReconnect } from "../lib/network";

function formatDate(iso: string): string {
  if (!iso) return "";
  return new Date(iso + "T12:00:00").toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export default function TripsPage() {
  const { user } = useAuth();
  const [trips, setTrips] = useState<TripData[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  // Deleting a trip is irreversible and the button sits ~22px tall directly
  // beside the full-row link, so a mis-tap destroyed data with no undo.
  const [confirmingDelete, setConfirmingDelete] = useState<number | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // A failed load says so instead of "No trips yet" (item 19).
  const [loadError, setLoadError] = useState<string | null>(null);
  const load = useCallback(() => {
    getTrips()
      .then((t) => { setTrips(t); setLoadError(null); })
      .catch((e) => setLoadError(friendlyError(e, "Couldn't load your trips.")))
      .finally(() => setLoading(false));
  }, []);

  // Keyed on the id: the user object changes on every token refresh.
  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    load();
  }, [userId, load]);

  useEffect(() => {
    if (!userId || !loadError) return;
    return onReconnect(load);
  }, [userId, loadError, load]);

  const handleCreate = async () => {
    if (!newName.trim()) return;
    setCreating(true);
    const trip = await createTrip(newName.trim());
    setTrips((prev) => [trip, ...prev]);
    track("trip_created", {});
    setNewName("");
    setCreating(false);
  };

  const handleDelete = async (tripId: number) => {
    setConfirmingDelete(null);
    setDeleteError(null);
    try {
      await deleteTrip(tripId);
    } catch {
      // Keep the row until the delete succeeds.
      setDeleteError("Couldn't delete that trip. Please try again.");
      return;
    }
    setTrips((prev) => prev.filter((t) => t.id !== tripId));
    track("trip_deleted", { trip_id: tripId });
  };

  if (!user) {
    return (
      <div className="trips-page">
        <Helmet>
          <title>My Trips · Campable</title>
        </Helmet>
        <h1>My Trips</h1>
        <div className="trips-signed-out">
          <p>Sign in to save and manage trips.</p>
          <button type="button" className="btn-primary" onClick={() => requestSignIn("trips_page")}>
            Sign in
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="trips-page">
      <Helmet>
        <title>My Trips · Campable</title>
        <meta name="description" content="Manage your camping trips and itineraries." />
      </Helmet>
      <h1>My Trips</h1>
      {deleteError && (
        <div className="error-banner" role="alert">{deleteError}</div>
      )}

      <div className="trip-create-row">
        <input
          type="text"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="New trip name..."
          aria-label="New trip name"
          maxLength={200}
          onKeyDown={(e) => e.key === "Enter" && handleCreate()}
          className="trip-name-input"
        />
        <button
          onClick={handleCreate}
          disabled={creating || !newName.trim()}
          className="btn-primary"
        >
          Create
        </button>
      </div>

      {/* A failed reload keeps the list it already has (item 19). */}
      {loadError && !loading && (
        <div className="error-banner" role="alert">
          {loadError}{" "}
          <button type="button" className="error-banner-retry" onClick={load}>Try again</button>
        </div>
      )}

      {loading ? (
        <p className="trips-loading">Loading trips...</p>
      ) : loadError && trips.length === 0 ? null : trips.length === 0 ? (
        <p className="trips-empty">
          No trips yet. Create one above, or save campgrounds from search results.
        </p>
      ) : (
        <ul className="trip-list">
          {trips.map((trip) => (
            <li key={trip.id} className="trip-list-item">
              <Link to={`/trips/${trip.id}`} className="trip-link">
                <span className="trip-name">{trip.name}</span>
                <span className="trip-meta">
                  {trip.campground_count ?? 0} campground{(trip.campground_count ?? 0) !== 1 ? "s" : ""}
                  {trip.start_date && (
                    <> &middot; {formatDate(trip.start_date)}</>
                  )}
                  {trip.end_date && trip.start_date && (
                    <> &ndash; {formatDate(trip.end_date)}</>
                  )}
                </span>
              </Link>
              {confirmingDelete === trip.id ? (
                <span className="trip-delete-confirm">
                  <button
                    className="trip-delete-btn danger"
                    onClick={(e) => { e.preventDefault(); handleDelete(trip.id); }}
                    aria-label={`Confirm delete ${trip.name}`}
                  >
                    Delete
                  </button>
                  <button
                    className="trip-delete-btn"
                    onClick={(e) => { e.preventDefault(); setConfirmingDelete(null); }}
                    aria-label="Cancel delete"
                  >
                    Cancel
                  </button>
                </span>
              ) : (
              <button
                className="trip-delete-btn"
                onClick={(e) => {
                  e.preventDefault();
                  setConfirmingDelete(trip.id);
                }}
                title="Delete trip"
                aria-label={`Delete ${trip.name}`}
              >
                &times;
              </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
