import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../hooks/useAuth";
import { track } from "../api";

const TAG_OPTIONS = [
  "lakeside", "riverside", "beach", "old-growth", "forest", "alpine",
  "rv-friendly", "tent-only", "walk-in", "trails", "swimming", "fishing",
  "boating", "pet-friendly", "kid-friendly", "accessible", "campfire",
  "remote", "hot-springs", "waterfall",
];

const SAVE_ERROR = "Couldn't save that. Try again, or skip and set it later in your account.";

export function OnboardingModal({ onClose }: { onClose: () => void }) {
  const { updateProfile } = useAuth();
  const [step, setStep] = useState(1);
  const [homeBase, setHomeBase] = useState("");
  const [selectedTags, setSelectedTags] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const promptRef = useRef<HTMLHeadingElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const closedRef = useRef(false);
  // A backdrop tap skips only when it starts on the backdrop: a text drag out
  // of the input, or a tap to dismiss the keyboard, must not end onboarding.
  const pressStartedOnBackdrop = useRef(false);

  // Skip never waits on the network: a new user must always be able to get
  // past this dialog. The save that marks onboarding done is best effort.
  const handleSkip = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    track("onboarding_skipped", { step });
    updateProfile({ onboarding_complete: true }).catch(() => {});
    onClose();
  }, [onClose, step, updateProfile]);

  // Focus trap + Escape to skip
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        handleSkip();
        return;
      }
      if (e.key === "Tab" && modalRef.current) {
        const focusable = modalRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement as HTMLElement | null;
        // Focus can sit outside the list (the step 2 prompt) or outside the
        // dialog (the body): pull it back in rather than let Tab leave.
        if (!active || !Array.from(focusable).includes(active)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [handleSkip]);

  // Step 2 replaces the focused input, so move focus to its prompt.
  useEffect(() => {
    if (step === 2) promptRef.current?.focus();
  }, [step]);

  // The error sits above the content, which may be scrolled past.
  useEffect(() => {
    if (error && scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [error]);

  const toggleTag = (tag: string) => {
    setSelectedTags((prev) => {
      const next = new Set(prev);
      if (next.has(tag)) {
        next.delete(tag);
      } else if (next.size < 5) {
        next.add(tag);
      }
      return next;
    });
  };

  const handleStep1 = async () => {
    if (saving) return;
    setError(null);
    if (homeBase.trim()) {
      setSaving(true);
      try {
        await updateProfile({ home_base: homeBase.trim() });
      } catch {
        if (!closedRef.current) setError(SAVE_ERROR);
        return;
      } finally {
        if (!closedRef.current) setSaving(false);
      }
    }
    if (!closedRef.current) setStep(2);
  };

  const handleStep2 = async () => {
    if (saving) return;
    setError(null);
    setSaving(true);
    try {
      await updateProfile({
        preferred_tags: Array.from(selectedTags),
        onboarding_complete: true,
      });
    } catch {
      if (!closedRef.current) {
        setError(SAVE_ERROR);
        setSaving(false);
      }
      return;
    }
    if (closedRef.current) return;
    closedRef.current = true;
    track("onboarding_completed", { tags_selected: selectedTags.size });
    onClose();
  };

  return (
    <div
      className="watch-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Welcome setup"
      onPointerDown={(e) => {
        pressStartedOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && pressStartedOnBackdrop.current) handleSkip();
        pressStartedOnBackdrop.current = false;
      }}
    >
      <div className="onboarding-modal" ref={modalRef}>
        {/* Content scrolls; the actions below it never leave the screen. */}
        <div className="onboarding-scroll" ref={scrollRef}>
          <div className="onboarding-header">
            <h2>Welcome to campable</h2>
            <h3 className="onboarding-subtitle" ref={promptRef} tabIndex={-1}>
              {step === 1
                ? "Set your home base for drive time estimates"
                : "Pick your favorite camping styles (up to 5)"}
            </h3>
            <span className="onboarding-step">Step {step} of 2</span>
          </div>

          {error && (
            <p className="onboarding-error" role="alert">
              {error}
            </p>
          )}

          {step === 1 ? (
            <div className="onboarding-body">
              <label htmlFor="onboarding-home" className="onboarding-label">
                Home base city
              </label>
              <input
                id="onboarding-home"
                type="text"
                value={homeBase}
                onChange={(e) => setHomeBase(e.target.value)}
                placeholder="e.g. Seattle, WA"
                maxLength={200}
                className="onboarding-input"
                autoFocus
                onKeyDown={(e) => e.key === "Enter" && handleStep1()}
              />
            </div>
          ) : (
            <div className="onboarding-body">
              <div className="onboarding-tags" role="group" aria-label="Preferred tags">
                {TAG_OPTIONS.map((tag) => (
                  <button
                    key={tag}
                    className={`onboarding-tag${selectedTags.has(tag) ? " selected" : ""}`}
                    onClick={() => toggleTag(tag)}
                    aria-pressed={selectedTags.has(tag)}
                    type="button"
                  >
                    {tag}
                  </button>
                ))}
              </div>
              <p className="onboarding-tag-count">
                {selectedTags.size}/5 selected
              </p>
            </div>
          )}
        </div>

        <div className="onboarding-actions">
          <button className="btn-secondary" onClick={handleSkip}>
            Skip
          </button>
          {/* aria-disabled, not disabled: a disabled button drops focus to
              the page behind the dialog. The handlers ignore presses while
              saving. */}
          <button
            className="btn-primary"
            onClick={step === 1 ? handleStep1 : handleStep2}
            aria-disabled={saving}
          >
            {saving ? "Saving..." : step === 1 ? "Next" : "Done"}
          </button>
        </div>
      </div>
    </div>
  );
}
