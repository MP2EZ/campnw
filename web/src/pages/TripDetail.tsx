import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import { getTrip, updateTrip, deleteTrip, removeCampgroundFromTrip } from "../api";
import type { TripData, TripCampground } from "../api";
import { useAuth } from "../hooks/useAuth";
import { SOURCE_LABELS } from "../lib/sources";
import { ShareButton } from "../components/ShareButton";
import { ApiError, friendlyError, onReconnect } from "../lib/network";

export default function TripDetail() {
  const { tripId } = useParams<{ tripId: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [trip, setTrip] = useState<TripData | null>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState("");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // When a control swaps for another (edit, delete confirm), focus moves to
  // its replacement instead of dropping to the page (item 21).
  const editBtnRef = useRef<HTMLButtonElement>(null);
  const confirmBtnRef = useRef<HTMLButtonElement>(null);
  const deleteBtnRef = useRef<HTMLButtonElement>(null);
  const swapped = useRef(false);
  useEffect(() => {
    if (!swapped.current) return;
    if (!editing) editBtnRef.current?.focus();
  }, [editing]);
  useEffect(() => {
    if (!swapped.current) return;
    (confirmingDelete ? confirmBtnRef : deleteBtnRef).current?.focus();
  }, [confirmingDelete]);

  // Only a 404 is "not found"; anything else is a failed load with a
  // retry (item 19).
  const [loadError, setLoadError] = useState<string | null>(null);
  const load = useCallback(() => {
    if (!tripId) return;
    getTrip(Number(tripId))
      .then((t) => { setTrip(t); setLoadError(null); })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 404) {
          setTrip(null);
          setLoadError(null);
        } else {
          // Keep a trip already on screen; say the reload failed.
          setLoadError(friendlyError(e, "Couldn't load this trip."));
        }
      })
      .finally(() => setLoading(false));
  }, [tripId]);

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

  const handleSaveName = async () => {
    if (!trip || !editName.trim()) return;
    const updated = await updateTrip(trip.id, { name: editName.trim() });
    setTrip(updated);
    setEditing(false);
  };

  const handleDelete = async () => {
    if (!trip) return;
    setConfirmingDelete(false);
    setActionError(null);
    try {
      await deleteTrip(trip.id);
    } catch {
      setActionError("Couldn't delete that trip. Please try again.");
      return;
    }
    navigate("/trips");
  };

  const handleRemoveCampground = async (cg: TripCampground) => {
    if (!trip) return;
    setActionError(null);
    try {
      await removeCampgroundFromTrip(trip.id, cg.facility_id, cg.source);
    } catch {
      setActionError(`Couldn't remove ${cg.name || "that campground"}. Please try again.`);
      return;
    }
    setTrip({
      ...trip,
      campgrounds: (trip.campgrounds || []).filter(
        (c) => !(c.facility_id === cg.facility_id && c.source === cg.source),
      ),
    });
  };

  if (!user) {
    return (
      <div className="trip-detail">
        <p>Sign in to view trips.</p>
      </div>
    );
  }

  if (loading) {
    return <div className="trip-detail"><p>Loading...</p></div>;
  }

  if (!trip && loadError) {
    return (
      <div className="trip-detail">
        <div className="error-banner" role="alert">
          {loadError}{" "}
          <button type="button" className="error-banner-retry" onClick={load}>Try again</button>
        </div>
      </div>
    );
  }

  if (!trip) {
    return (
      <div className="trip-detail">
        <p>Trip not found.</p>
        <Link to="/trips">Back to trips</Link>
      </div>
    );
  }

  const campgrounds = trip.campgrounds || [];

  return (
    <div className="trip-detail">
      <Link to="/trips" className="trip-back-link">&larr; All trips</Link>

      {actionError && (
        <div className="error-banner" role="alert">{actionError}</div>
      )}

      <div className="trip-detail-header">
        {editing ? (
          <div className="trip-edit-name">
            <input
              type="text"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleSaveName()}
              maxLength={200}
              className="trip-name-input"
              aria-label="Trip name"
              autoFocus
            />
            <button onClick={handleSaveName} className="btn-primary">Save</button>
            <button onClick={() => setEditing(false)} className="btn-secondary">Cancel</button>
          </div>
        ) : (
          <>
            <h1 className="trip-detail-title">{trip.name}</h1>
            <button
              ref={editBtnRef}
              className="trip-edit-btn"
              onClick={() => { swapped.current = true; setEditName(trip.name); setEditing(true); }}
              title="Edit name"
            >
              Edit
            </button>
            <ShareButton tripId={trip.id} />
            {confirmingDelete ? (
              <span className="trip-delete-confirm">
                <button
                  ref={confirmBtnRef}
                  className="trip-delete-btn danger"
                  onClick={handleDelete}
                  aria-label="Confirm delete trip"
                >
                  Delete
                </button>
                <button
                  className="trip-delete-btn"
                  onClick={() => setConfirmingDelete(false)}
                  aria-label="Cancel delete"
                >
                  Cancel
                </button>
              </span>
            ) : (
            <button
              ref={deleteBtnRef}
              className="trip-delete-btn"
              onClick={() => { swapped.current = true; setConfirmingDelete(true); }}
              title="Delete trip"
            >
              Delete trip
            </button>
            )}
          </>
        )}
      </div>

      {trip.notes && <p className="trip-notes">{trip.notes}</p>}

      <h3>Campgrounds ({campgrounds.length})</h3>
      {campgrounds.length === 0 ? (
        <p className="trips-empty">
          No campgrounds yet. Add some from search results.
        </p>
      ) : (
        <ul className="trip-campground-list">
          {campgrounds.map((cg) => (
            <li key={`${cg.facility_id}-${cg.source}`} className="trip-campground-item">
              <div className="trip-campground-info">
                <span className="trip-campground-name">{cg.name || cg.facility_id}</span>
                <span className={`source-badge source-${cg.source}`}>
                  {SOURCE_LABELS[cg.source] || cg.source}
                </span>
              </div>
              <button
                className="trip-remove-btn"
                onClick={() => handleRemoveCampground(cg)}
                title={`Remove ${cg.name || cg.facility_id}`}
                aria-label={`Remove ${cg.name || cg.facility_id} from trip`}
              >
                &times;
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
