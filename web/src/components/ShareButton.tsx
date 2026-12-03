import { useState } from "react";
import { Capacitor } from "@capacitor/core";
import { createShareLink, track } from "../api";
import { shareUrl } from "../lib/shareFile";

interface ShareButtonProps {
  watchId?: number;
  tripId?: number;
}

const LINK_FAILED = "Couldn't create a share link.";

/** Copies the link on the web. Safari only allows a clipboard write during
 * the tap, so the write starts now with the link still on its way. */
async function copyWhenReady(link: Promise<string>): Promise<void> {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    await navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": link.then((url) => new Blob([url], { type: "text/plain" })),
      }),
    ]);
  } else {
    await navigator.clipboard.writeText(await link);
  }
}

export function ShareButton({ watchId, tripId }: ShareButtonProps) {
  const [status, setStatus] = useState<"idle" | "copying" | "copied">("idle");
  const [error, setError] = useState<string | null>(null);
  const native = Capacitor.isNativePlatform();
  const type = watchId ? "watch" : "trip";

  const handleShare = async () => {
    setStatus("copying");
    setError(null);
    // The app's own origin is capacitor://localhost: share the site's link.
    const origin = native ? "https://campable.co" : window.location.origin;
    const link = createShareLink({ watch_id: watchId, trip_id: tripId })
      .then(({ uuid }) => `${origin}/shared/${uuid}`);
    const linkError = link.then(
      () => null,
      (e: unknown) => (e instanceof Error ? e.message : LINK_FAILED),
    );

    if (native) {
      // The iOS share sheet is its own confirmation (item 18).
      const failed = await linkError;
      if (failed) {
        setError(failed);
      } else {
        try {
          if (await shareUrl(await link)) {
            track("share_link_created", { type, via: "share_sheet" });
          }
        } catch {
          setError("Couldn't open sharing. Try again.");
        }
      }
      setStatus("idle");
      return;
    }

    try {
      await copyWhenReady(link);
    } catch {
      setError((await linkError) ?? "Couldn't copy the link. Try again.");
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
