import { useEffect, useRef, useState } from "react";
import { AppearanceControls } from "@/components/appearance-controls";
import { isChanged, useAppearance } from "@/lib/appearance";

/**
 * The accessibility button, in the corner of every screen.
 *
 * On every screen including the questionnaire a client opens, which is the
 * screen that most needs it: that person did not choose this software, has no
 * account, and may be reading it on a phone in a waiting room.
 *
 * It sits bottom-left because the page runs right to left -- the sidebar, the
 * headings and the buttons are all on the right, and the far corner is the
 * one place a floating thing covers nothing.
 */
export function AccessibilityButton() {
  const [open, setOpen] = useState(false);
  const a = useAppearance();
  const panel = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;

    // The panel is drawn above its own button, so it comes first in the
    // document: without this, Tab from the button walks past the panel into
    // the page behind it, and somebody using a keyboard cannot reach a single
    // one of these controls.
    panel.current?.querySelector<HTMLElement>("button, input")?.focus();

    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
        // Back where it came from, or the keyboard is left nowhere.
        trigger.current?.focus();
      }
    }

    function onClick(e: MouseEvent) {
      const t = e.target as Node;
      if (panel.current?.contains(t) || trigger.current?.contains(t)) return;
      setOpen(false);
    }

    document.addEventListener("keydown", onKey);
    // In the capture phase: a click that closes the panel should not also
    // press whatever was underneath it.
    document.addEventListener("mousedown", onClick, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick, true);
    };
  }, [open]);

  return (
    <div className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] left-4 z-50 sm:bottom-4 flex flex-col items-start gap-2 print:hidden">
      {open && (
        <div
          ref={panel}
          role="dialog"
          aria-label="נגישות ותצוגה"
          className="max-h-[min(34rem,80vh)] w-[min(22rem,calc(100vw-2rem))] overflow-y-auto
                     rounded-xl border border-rule bg-surface p-4 shadow-card"
        >
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="font-display text-base font-semibold">נגישות ותצוגה</h2>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
              }}
              aria-label="סגור"
              className="flex h-11 w-11 items-center justify-center rounded-md text-lg
                         text-ink-soft hover:bg-ground"
            >
              ✕
            </button>
          </div>

          <AppearanceControls compact />
        </div>
      )}

      <button
        ref={trigger}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="נגישות ותצוגה"
        title="נגישות ותצוגה"
        className="relative flex h-12 w-12 items-center justify-center rounded-full
                   bg-brand text-white shadow-card ring-2 ring-surface
                   hover:bg-brand-dark"
      >
        <AccessibilityMark />
        {/* A quiet mark that something here is not on its default, so the
            button also answers "did my change stick?". */}
        {isChanged(a) && (
          <span
            aria-hidden
            className="absolute -top-0.5 -left-0.5 h-3 w-3 rounded-full border-2 border-surface bg-warning"
          />
        )}
      </button>
    </div>
  );
}

/** The standard mark: a figure with its arms out, in a ring. */
function AccessibilityMark() {
  return (
    <svg viewBox="0 0 24 24" className="h-7 w-7" aria-hidden focusable="false">
      <circle cx="12" cy="12" r="10.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="12" cy="6.4" r="1.6" fill="currentColor" />
      <path
        d="M5.9 9.2c3.9 1.1 8.3 1.1 12.2 0"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <path
        d="M12 9.1v4.3m0 0-2.4 5.3m2.4-5.3 2.4 5.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
