import { useRef } from "react";
import { useModal } from "../hooks/useModal";

const SHORTCUTS = [
  { key: "w", description: "Open watchlist" },
  { key: "?", description: "Show this help" },
  { key: "Esc", description: "Close overlay" },
];

export function ShortcutHelpModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);

  useModal(panelRef, { onClose, active: open });

  if (!open) return null;

  return (
    <div className="watch-overlay" onClick={onClose}>
      <div
        className="watch-panel shortcut-modal"
        onClick={(e) => e.stopPropagation()}
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts"
      >
        <div className="watch-panel-header">
          <h2 tabIndex={-1} data-autofocus>Keyboard shortcuts</h2>
          <button className="watch-close" onClick={onClose} aria-label="Close">
            &times;
          </button>
        </div>
        <dl className="shortcut-list">
          {SHORTCUTS.map((s) => (
            <div key={s.key} className="shortcut-row">
              <dt><kbd>{s.key}</kbd></dt>
              <dd>{s.description}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
