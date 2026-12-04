"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import type { LabTabId } from "@/components/LabTabs";
import { scrollBehavior } from "@/lib/scrollChoreography";

const STORAGE_KEY = "galvani_tour_seen_v1";
// Reserve a little more than the rendered card needs so the spotlight never
// overlaps the target, even with long copy or a narrow viewport.
const CARD_HEIGHT = 320;
const GAP = 16;
const MARGIN = 16;

type PreferredSide = "bottom" | "left" | "right";

interface TourStep {
  target: string;
  title: string;
  body: string;
  preferredSide: PreferredSide;
}

const TOUR_STEPS: TourStep[] = [
  {
    target: "tour-hero",
    title: "Welcome to GALVANI",
    body: "Inspired by Frankenstein: when apps crash, they leave behind dead files. GALVANI stitches those files together right in your browser so you can watch the crash happen and find the cause.",
    preferredSide: "bottom",
  },
  {
    target: "tour-cadavers",
    title: "Pick a Crash",
    body: "Choose one of three pre-loaded incidents. Each loads a browser trace, server logs, and a config — no uploads needed.",
    preferredSide: "bottom",
  },
  {
    target: "tour-reanimate",
    title: "Reanimation Monitor",
    body: "Hit REANIMATE to replay the outage with sound. The Live Suture Ticker shows the browser request and stitched server log for the current second.",
    preferredSide: "bottom",
  },
  {
    target: "tour-tab-table",
    title: "The Operating Table",
    body: "Drop a real Chrome DevTools .har file, server .log/.jsonl stream, and .yaml/.json config. Redaction badges show what was scrubbed; View Raw Data opens the exact lines.",
    preferredSide: "bottom",
  },
  {
    target: "tour-tab-autopsy",
    title: "Autopsy & Living Graph",
    body: "Ranked Cause of Death cards explain the failure. Jump to Timestamp snaps the CRT to that second while the dependency graph shifts green → amber → crimson in Live Sync.",
    preferredSide: "right",
  },
  {
    target: "tour-tab-transplant",
    title: "Organ Transplant Surgery",
    body: "Edit config.yaml and hit TRANSPLANT & RE-SHOCK to watch the flatline revive into a green heartbeat above.",
    preferredSide: "left",
  },
  {
    target: "tour-tab-sql",
    title: "WASM SQLite Console",
    body: "Run real read-only SQL locally in your browser with Run Query. Test the sandbox against DROP TABLE, then export the scrubbed postmortem or Kiro Fix Spec from the header.",
    preferredSide: "left",
  },
];

const STEP_TABS: (LabTabId | null)[] = [
  null,
  null,
  null,
  "table",
  "autopsy",
  "transplant",
  "sql",
];

interface GuidedTourProps {
  open: boolean;
  dataReady: boolean;
  onOpen: () => void;
  onClose: () => void;
  onEnsureCadaver: () => void;
  onTabChange: (tab: LabTabId) => void;
}

function scrollTargetIntoView(element: HTMLElement): void {
  const viewportHeight = window.innerHeight;
  const rect = element.getBoundingClientRect();
  const tall = rect.height > viewportHeight * 0.6;
  const dockClearance = 360;
  const needed = CARD_HEIGHT + GAP + MARGIN;
  const spaceBelow = viewportHeight - rect.bottom;
  const spaceAbove = rect.top;
  const fullyVisible =
    rect.top >= MARGIN && rect.bottom <= viewportHeight - MARGIN;

  // If the whole target is visible and a side already has room, leave the
  // scroll position alone.
  if (!tall && fullyVisible && (spaceBelow >= needed || spaceAbove >= needed)) {
    return;
  }

  let desiredTop: number;

  if (tall) {
    desiredTop = 72;
  } else if (72 + rect.height + needed <= viewportHeight) {
    // Scroll the target near the top so the card fits below it.
    desiredTop = 72;
  } else {
    // Neither side can fit: slide the target above the bottom-docked bar when
    // possible so the dock does not cover its content.
    const topAboveDock =
      viewportHeight - dockClearance - rect.height - MARGIN;
    desiredTop = topAboveDock >= MARGIN ? topAboveDock : 72;
  }

  const delta = rect.top - desiredTop;
  if (Math.abs(delta) > 4) {
    window.scrollBy({ top: delta, behavior: scrollBehavior() });
  }
}

export function GuidedTour({
  open,
  dataReady,
  onOpen,
  onClose,
  onEnsureCadaver,
  onTabChange,
}: GuidedTourProps) {
  const [stepIndex, setStepIndex] = useState(0);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [isStepping, setIsStepping] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [cardHeight, setCardHeight] = useState(CARD_HEIGHT);
  const targetRef = useRef<HTMLElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const stepIndexRef = useRef(0);
  const stepTimerRef = useRef<number | null>(null);
  const stepStartedAtRef = useRef(0);

  const panelTransition = isStepping
    ? "left 320ms cubic-bezier(0.22, 1, 0.36, 1), top 320ms cubic-bezier(0.22, 1, 0.36, 1), width 320ms cubic-bezier(0.22, 1, 0.36, 1), height 320ms cubic-bezier(0.22, 1, 0.36, 1)"
    : "none";

  useEffect(() => {
    try {
      if (!window.localStorage.getItem(STORAGE_KEY)) onOpen();
    } catch {
      // Storage can be unavailable; the header button still works.
    }
  }, [onOpen]);

  useEffect(() => {
    if (open) {
      stepIndexRef.current = 0;
      setStepIndex(0);
      setDirection(1);
      setIsStepping(true);
      stepStartedAtRef.current = Date.now();
      if (stepTimerRef.current !== null) {
        window.clearTimeout(stepTimerRef.current);
      }
      stepTimerRef.current = window.setTimeout(
        () => setIsStepping(false),
        360,
      );
    }
  }, [open]);

  useEffect(
    () => () => {
      if (stepTimerRef.current !== null) {
        window.clearTimeout(stepTimerRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    if (!open) return;
    const tab = STEP_TABS[stepIndex];
    if (tab) onTabChange(tab);
  }, [open, stepIndex, onTabChange]);

  useEffect(() => {
    if (!open) return;
    const card = cardRef.current;
    if (!card) return;

    const update = () => setCardHeight(card.offsetHeight || CARD_HEIGHT);
    update();
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(update)
        : null;
    observer?.observe(card);
    return () => observer?.disconnect();
  }, [open, stepIndex]);

  const close = useCallback(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      // Ignore storage failures.
    }
    onClose();
  }, [onClose]);

  const goTo = useCallback((targetIndex: number) => {
    const clamped = Math.max(
      0,
      Math.min(targetIndex, TOUR_STEPS.length - 1),
    );
    if (clamped === stepIndexRef.current) return;

    setDirection(clamped > stepIndexRef.current ? 1 : -1);
    stepIndexRef.current = clamped;
    setStepIndex(clamped);
    setIsStepping(true);
    stepStartedAtRef.current = Date.now();
    if (stepTimerRef.current !== null) {
      window.clearTimeout(stepTimerRef.current);
    }
    stepTimerRef.current = window.setTimeout(
      () => setIsStepping(false),
      360,
    );
  }, []);

  const next = useCallback(
    () => goTo(stepIndexRef.current + 1),
    [goTo],
  );

  const previous = useCallback(
    () => goTo(stepIndexRef.current - 1),
    [goTo],
  );

  // Locate the target, retrying briefly while a cadaver loads, and scroll it
  // into a position that leaves room for the guide card.
  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    let attempts = 0;
    let timer: number | undefined;

    const locate = () => {
      if (cancelled) return;
      const step = TOUR_STEPS[stepIndex];
      const element = document.querySelector<HTMLElement>(
        `[data-tour="${step.target}"]`,
      );

      if (element) {
        targetRef.current = element;
        scrollTargetIntoView(element);
        const nextRect = element.getBoundingClientRect();
        setRect(nextRect);
        setViewport({ width: window.innerWidth, height: window.innerHeight });
        return;
      }

      if (attempts < 12) {
        attempts += 1;
        timer = window.setTimeout(locate, 200);
      } else {
        targetRef.current = null;
        setRect(null);
      }
    };

    locate();

    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [open, stepIndex, dataReady]);

  // Keep the cutout locked to the target through scroll, resize, and layout
  // changes. A rAF loop plus observers guarantees no drift.
  useEffect(() => {
    if (!open) return;

    let frame = 0;
    const tick = () => {
      const element = targetRef.current;
      if (element) {
        const next = element.getBoundingClientRect();
        setRect((previous) => {
          if (
            previous &&
            Math.abs(previous.left - next.left) < 0.5 &&
            Math.abs(previous.top - next.top) < 0.5 &&
            Math.abs(previous.width - next.width) < 0.5 &&
            Math.abs(previous.height - next.height) < 0.5
          ) {
            return previous;
          }
          return next;
        });
        setViewport((previous) =>
          previous.width === window.innerWidth &&
          previous.height === window.innerHeight
            ? previous
            : { width: window.innerWidth, height: window.innerHeight },
        );
      }
      frame = window.requestAnimationFrame(tick);
    };

    frame = window.requestAnimationFrame(tick);
    const onMove = () => {
      const element = targetRef.current;
      if (element) setRect(element.getBoundingClientRect());
      // Once the step's programmatic scroll has settled, manual scrolling
      // should track instantly instead of animating the cutout.
      if (Date.now() - stepStartedAtRef.current > 450) {
        setIsStepping(false);
      }
    };
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(onMove)
        : null;
    if (targetRef.current) observer?.observe(targetRef.current);

    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
      observer?.disconnect();
    };
  }, [open, stepIndex, dataReady]);

  useEffect(() => {
    if (!open) return;
    if (stepIndex >= 1) onEnsureCadaver();
  }, [open, stepIndex, onEnsureCadaver]);

  useEffect(() => {
    if (!open) return;
    const onJumpToMonitor = () => goTo(3);
    window.addEventListener("galvani:jump-to-monitor", onJumpToMonitor);
    return () =>
      window.removeEventListener("galvani:jump-to-monitor", onJumpToMonitor);
  }, [open, goTo]);

  useEffect(() => {
    if (!open) return;

    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement) {
        if (
          target.isContentEditable ||
          target.closest("input, textarea, select, [contenteditable='true']")
        ) {
          return;
        }
      }

      // Let an open raw-data/postmortem modal own the keyboard.
      if (
        document.querySelector(
          '[aria-modal="true"]:not([aria-label="Guided tour"])',
        )
      ) {
        return;
      }

      if (event.key === "ArrowRight") {
        event.preventDefault();
        next();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        previous();
      } else if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, close, next, previous]);

  const layout = useMemo(() => {
    const viewportWidth = viewport.width || 1024;
    const viewportHeight = viewport.height || 768;
    const cardWidth = Math.min(448, viewportWidth - MARGIN * 2);
    const dockWidth = Math.min(672, viewportWidth - MARGIN * 2);
    const height = Math.min(cardHeight, viewportHeight - MARGIN * 2);
    const step = TOUR_STEPS[stepIndex];

    const dock = {
      mode: "docked" as const,
      style: {
        left: "50%",
        bottom: 16,
        transform: "translateX(-50%)",
        width: dockWidth,
      },
      arrowLeft: 0,
      arrowTop: 0,
    };

    if (!rect) return dock;

    const isDesktop = viewportWidth >= 1024;
    const visibleTop = Math.max(rect.top, 0);
    const visibleBottom = Math.min(rect.bottom, viewportHeight);
    const visibleCenterY = (visibleTop + visibleBottom) / 2;
    const sideTop = Math.max(
      MARGIN,
      Math.min(visibleCenterY - height / 2, viewportHeight - height - MARGIN),
    );
    const sideArrowTop = Math.max(
      20,
      Math.min(visibleCenterY - sideTop, height - 20),
    );

    // Desktop side-by-side placement: the card sits over the dimmed adjacent
    // column while the spotlighted column stays fully interactive.
    if (
      isDesktop &&
      step.preferredSide === "right" &&
      viewportWidth - rect.right >= cardWidth + 24
    ) {
      return {
        mode: "right" as const,
        style: { left: rect.right + 20, top: sideTop, width: cardWidth },
        arrowLeft: 0,
        arrowTop: sideArrowTop,
      };
    }

    if (
      isDesktop &&
      step.preferredSide === "left" &&
      rect.left >= cardWidth + 24
    ) {
      return {
        mode: "left" as const,
        style: {
          left: rect.left - cardWidth - 20,
          top: sideTop,
          width: cardWidth,
        },
        arrowLeft: 0,
        arrowTop: sideArrowTop,
      };
    }

    // Stacked/mobile fallback: below -> above -> bottom-docked bar.
    const tall = rect.height > viewportHeight * 0.6;
    const spaceBelow = viewportHeight - rect.bottom;
    const spaceAbove = rect.top;
    const canPlaceBelow = !tall && spaceBelow >= height + GAP + MARGIN;
    const canPlaceAbove = !tall && spaceAbove >= height + GAP + MARGIN;

    if (!canPlaceBelow && !canPlaceAbove) return dock;

    const mode = canPlaceBelow ? "below" : "above";
    let left = rect.left + rect.width / 2 - cardWidth / 2;
    left = Math.max(
      MARGIN,
      Math.min(left, viewportWidth - cardWidth - MARGIN),
    );
    const top =
      mode === "below" ? rect.bottom + GAP : rect.top - height - GAP;
    const arrowLeft = Math.max(
      20,
      Math.min(rect.left + rect.width / 2 - left, cardWidth - 20),
    );

    return {
      mode,
      style: { left, top, width: cardWidth },
      arrowLeft,
      arrowTop: 0,
    };
  }, [rect, viewport, stepIndex, cardHeight]);

  if (!open) return null;

  const step = TOUR_STEPS[stepIndex];
  const isLast = stepIndex === TOUR_STEPS.length - 1;
  const hole = rect
    ? {
        left: Math.max(0, rect.left - 6),
        top: Math.max(0, rect.top - 6),
        right: Math.min(viewport.width, rect.right + 6),
        bottom: Math.min(viewport.height, rect.bottom + 6),
      }
    : null;

  return (
    <div
      className="pointer-events-none fixed inset-0 z-[90]"
      role="dialog"
      aria-modal="true"
      aria-label="Guided tour"
    >
      {hole ? (
        <>
          <div
            className="pointer-events-auto fixed left-0 top-0 w-full bg-black/65"
            style={{ height: hole.top, zIndex: 90, transition: panelTransition }}
          />
          <div
            className="pointer-events-auto fixed bottom-0 left-0 w-full bg-black/65"
            style={{
              top: hole.bottom,
              height: Math.max(0, viewport.height - hole.bottom),
              zIndex: 90,
              transition: panelTransition,
            }}
          />
          <div
            className="pointer-events-auto fixed left-0 bg-black/65"
            style={{
              top: hole.top,
              width: hole.left,
              height: Math.max(0, hole.bottom - hole.top),
              zIndex: 90,
              transition: panelTransition,
            }}
          />
          <div
            className="pointer-events-auto fixed bg-black/65"
            style={{
              left: hole.right,
              top: hole.top,
              width: Math.max(0, viewport.width - hole.right),
              height: Math.max(0, hole.bottom - hole.top),
              zIndex: 90,
              transition: panelTransition,
            }}
          />
          <div
            className="galvani-spotlight-breathe pointer-events-none fixed border-2 border-brass"
            style={{
              left: hole.left,
              top: hole.top,
              width: Math.max(0, hole.right - hole.left),
              height: Math.max(0, hole.bottom - hole.top),
              zIndex: 95,
              transition: panelTransition,
            }}
          />
        </>
      ) : (
        <div
          className="pointer-events-auto fixed inset-0 bg-black/65"
          style={{ zIndex: 90 }}
        />
      )}

      <div
        ref={cardRef}
        className="pointer-events-auto fixed max-h-[calc(100vh-32px)] overflow-y-auto border-2 border-ink bg-specimen p-5 shadow-[6px_6px_0_#A16207]"
        style={{ ...layout.style, zIndex: 100 }}
      >
        {layout.mode === "below" ? (
          <span
            className="absolute -top-[9px] h-4 w-4 -translate-x-1/2 rotate-45 border-l-2 border-t-2 border-ink bg-specimen"
            style={{ left: layout.arrowLeft }}
          />
        ) : null}
        {layout.mode === "above" ? (
          <span
            className="absolute -bottom-[9px] h-4 w-4 -translate-x-1/2 rotate-45 border-b-2 border-r-2 border-ink bg-specimen"
            style={{ left: layout.arrowLeft }}
          />
        ) : null}
        {layout.mode === "right" ? (
          <span
            className="absolute -left-[10px] h-4 w-3 bg-ink"
            style={{
              top: layout.arrowTop,
              clipPath: "polygon(100% 0, 0 50%, 100% 100%)",
            }}
          />
        ) : null}
        {layout.mode === "left" ? (
          <span
            className="absolute -right-[10px] h-4 w-3 bg-ink"
            style={{
              top: layout.arrowTop,
              clipPath: "polygon(0 0, 100% 50%, 0 100%)",
            }}
          />
        ) : null}

        <div
          key={stepIndex}
          className="galvani-tour-card-step"
          style={
            { "--tour-slide-x": `${direction * 8}px` } as CSSProperties
          }
        >
          <div className="flex items-center justify-between gap-3">
            <span className="border border-brass px-3 py-1 text-sm font-semibold uppercase tracking-[0.12em] text-brass">
              STEP {stepIndex + 1} OF {TOUR_STEPS.length}
            </span>
          <button
            type="button"
            onClick={close}
            className="text-sm font-semibold uppercase tracking-[0.1em] text-ink-muted underline hover:text-crimson"
          >
            Skip
          </button>
        </div>

        <h3 className="mt-3 font-serif text-xl leading-tight">{step.title}</h3>
        <p className="mt-2 text-base leading-relaxed text-ink-muted">
          {step.body}
        </p>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {TOUR_STEPS.map((tourStep, index) => (
              <button
                key={tourStep.target}
                type="button"
                aria-label={`Go to step ${index + 1}`}
                onClick={() => goTo(index)}
                className={`h-3 w-3 border border-ink ${
                  index === stepIndex ? "bg-brass" : "bg-parchment"
                }`}
              />
            ))}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={previous}
              disabled={stepIndex === 0}
              className="border border-ink bg-parchment px-3 py-2 text-sm font-semibold uppercase tracking-[0.08em] hover:bg-ink hover:text-parchment disabled:cursor-not-allowed disabled:opacity-40"
            >
              ← Previous
            </button>
            <button
              type="button"
              onClick={isLast ? close : next}
              className="border border-ink bg-ink px-3 py-2 text-sm font-semibold uppercase tracking-[0.08em] text-parchment hover:bg-brass"
            >
              {isLast ? "Finish Tour" : "Next →"}
            </button>
          </div>
        </div>

        {layout.mode === "docked" ? (
          <div className="mt-4 h-1 w-full bg-ink/10">
            <div
              className="galvani-progress-fill h-1 bg-brass"
              style={{
                width: `${((stepIndex + 1) / TOUR_STEPS.length) * 100}%`,
              }}
            />
          </div>
        ) : null}
        </div>
      </div>
    </div>
  );
}