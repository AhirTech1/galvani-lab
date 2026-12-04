/**
 * Intentional scroll choreography for GALVANI.
 *
 * Keeps the user's eye on the right specimen: smooth section landings,
 * transient focus rings, CRT pulses, and body-scroll locking for modals.
 */

export const GALVANI_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function scrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? "auto" : "smooth";
}

function resolveElement(selectorOrId: string): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const selector =
    selectorOrId.startsWith("#") ||
    selectorOrId.startsWith(".") ||
    selectorOrId.startsWith("[")
      ? selectorOrId
      : `#${selectorOrId}`;
  return document.querySelector<HTMLElement>(selector);
}

/** Scroll to a section with breathing room above it. */
export function scrollToTarget(
  selectorOrId: string,
  align: "center" | "start" | "top" = "center",
): void {
  if (typeof window === "undefined") return;
  const element = resolveElement(selectorOrId);
  if (!element) {
    if (align === "top") {
      window.scrollTo({ top: 0, behavior: scrollBehavior() });
    }
    return;
  }

  const rect = element.getBoundingClientRect();
  const current = window.scrollY;
  let offset: number;

  if (align === "top") {
    offset = 0;
  } else if (align === "start") {
    offset = 96;
  } else {
    const visibleHeight = Math.min(rect.height, window.innerHeight * 0.8);
    offset = Math.max(16, (window.innerHeight - visibleHeight) / 2);
  }

  window.scrollTo({
    top: Math.max(0, current + rect.top - offset),
    behavior: scrollBehavior(),
  });
}

export function scrollToTop(): void {
  if (typeof window === "undefined") return;
  window.scrollTo({ top: 0, behavior: scrollBehavior() });
}

export function flashFocus(
  selectorOrElement: string | HTMLElement,
  tone: "brass" | "crimson" = "brass",
): void {
  if (typeof document === "undefined") return;
  const element =
    typeof selectorOrElement === "string"
      ? resolveElement(selectorOrElement)
      : selectorOrElement;
  if (!element) return;

  const className =
    tone === "crimson"
      ? "galvani-focus-flash-crimson"
      : "galvani-focus-flash";
  element.classList.remove(
    "galvani-focus-flash",
    "galvani-focus-flash-crimson",
  );
  // Restart the animation if the same element is targeted twice.
  void element.offsetWidth;
  element.classList.add(className);
  window.setTimeout(() => element.classList.remove(className), 950);
}

export function pulseCrt(): void {
  if (typeof document === "undefined") return;
  const crt = document.getElementById("reanimation-crt");
  if (!crt) return;
  crt.classList.remove("galvani-crt-pulse");
  void crt.offsetWidth;
  crt.classList.add("galvani-crt-pulse");
  window.setTimeout(() => crt.classList.remove("galvani-crt-pulse"), 950);
}

/** Jump to the ECG monitor, flash it, and pulse the CRT. */
export function scrollToMonitorAndPulse(): void {
  scrollToTarget("reanimation-monitor", "center");
  const monitor = resolveElement("reanimation-monitor");
  if (monitor) flashFocus(monitor, "crimson");
  pulseCrt();
}

let scrollLockCount = 0;
let lockedScrollY = 0;

/** Lock body scroll without losing the user's exact position. */
export function lockBodyScroll(): void {
  if (typeof document === "undefined") return;
  if (scrollLockCount === 0) {
    lockedScrollY = window.scrollY;
    const body = document.body;
    body.style.position = "fixed";
    body.style.top = `-${lockedScrollY}px`;
    body.style.left = "0";
    body.style.right = "0";
    body.style.width = "100%";
    body.style.overflow = "hidden";
  }
  scrollLockCount += 1;
}

export function unlockBodyScroll(): void {
  if (typeof document === "undefined") return;
  scrollLockCount = Math.max(0, scrollLockCount - 1);
  if (scrollLockCount > 0) return;

  const body = document.body;
  body.style.position = "";
  body.style.top = "";
  body.style.left = "";
  body.style.right = "";
  body.style.width = "";
  body.style.overflow = "";
  window.scrollTo({ top: lockedScrollY, behavior: "auto" });
}