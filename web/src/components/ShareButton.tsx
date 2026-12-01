import { useState } from "react";
import { Capacitor } from "@capacitor/core";
import { createShareLink, track } from "../api";

interface ShareButtonProps {
  watchId?: number;
  tripId?: number;
}

export function ShareButton({ watchId, tripId }: ShareButtonProps) {
  const [status, setStatus] = useState<"idle" | "copying" | "copied">("idle");

  const handleShare = async () => {
    setStatus("copying");
    try {
      const { uuid } = await createShareLink({
        watch_id: watchId,
        trip_id: tripId,
      });
      // The app's own origin is capacitor://localhost: share the site's link.
      const origin = Capacitor.isNativePlatform() ? "https://campable.co" : window.location.origin;
      const url = `${origin}/shared/${uuid}`;
      await navigator.clipboard.writeText(url);
      setStatus("copied");
      track("share_link_created", { type: watchId ? "watch" : "trip" });
      setTimeout(() => setStatus("idle"), 4000);
    } catch {
      setStatus("idle");
    }
  };

  if (status === "copied") {
    return <span className="share-copied" role="status">Link copied</span>;
  }

  return (
    <button
      className="share-btn"
      onClick={handleShare}
      disabled={status === "copying"}
      title="Copy share link"
    >
      Share
    </button>
  );
}
