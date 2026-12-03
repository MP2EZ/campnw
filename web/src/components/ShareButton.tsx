import { useState } from "react";
import { Capacitor } from "@capacitor/core";
import { createShareLink, track } from "../api";
import { shareUrl } from "../lib/shareFile";

interface ShareButtonProps {
  watchId?: number;
  tripId?: number;
}

export function ShareButton({ watchId, tripId }: ShareButtonProps) {
  const [status, setStatus] = useState<"idle" | "copying" | "copied">("idle");
  const [error, setError] = useState<string | null>(null);
  const native = Capacitor.isNativePlatform();

  const handleShare = async () => {
    setStatus("copying");
    setError(null);
    let url: string;
    try {
      const { uuid } = await createShareLink({
        watch_id: watchId,
        trip_id: tripId,
      });
      // The app's own origin is capacitor://localhost: share the site's link.
      const origin = native ? "https://campable.co" : window.location.origin;
      url = `${origin}/shared/${uuid}`;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't create a share link.");
      setStatus("idle");
      return;
    }
    const type = watchId ? "watch" : "trip";
    if (native) {
      // The iOS share sheet is its own confirmation (item 18).
      try {
        await shareUrl(url);
        track("share_link_created", { type, via: "share_sheet" });
      } catch {
        setError("Couldn't open sharing. Try again.");
      }
      setStatus("idle");
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      setError("Couldn't copy the link. Try again.");
      setStatus("idle");
      return;
    }
    setStatus("copied");
    track("share_link_created", { type, via: "clipboard" });
    setTimeout(() => setStatus("idle"), 4000);
  };

  if (status === "copied") {
    return <span className="share-copied" role="status">Link copied</span>;
  }

  return (
    <>
      <button
        className="share-btn"
        onClick={handleShare}
        disabled={status === "copying"}
        title={native ? "Share link" : "Copy share link"}
      >
        Share
      </button>
      {error && <span className="share-error" role="alert">{error}</span>}
    </>
  );
}
