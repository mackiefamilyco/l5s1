/**
 * Accessibility helpers: modal focus trap, Escape handling, focus restoration,
 * and roving-tabindex keyboard navigation for tablists.
 * Pure functions are unit-tested in frontend/tests/a11y.test.js.
 */

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

/**
 * Compute the next index in a circular focus trap for Tab / Shift+Tab.
 * Returns -1 when there are no focusable items.
 */
export function nextFocusIndex(currentIndex, count, shiftKey) {
  if (!count || count <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= count) {
    return shiftKey ? count - 1 : 0;
  }
  if (shiftKey) {
    return currentIndex === 0 ? count - 1 : currentIndex - 1;
  }
  return currentIndex === count - 1 ? 0 : currentIndex + 1;
}

/**
 * Compute the next tab index for WAI-ARIA tablist navigation
 * (ArrowLeft, ArrowRight, Home, End). Returns null for unhandled keys.
 */
export function nextTabIndex(currentIndex, count, key) {
  if (!count || count <= 0) return null;
  if (key === "ArrowRight") return (currentIndex + 1) % count;
  if (key === "ArrowLeft") return (currentIndex - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/** Return visible, enabled focusable descendants inside container. */
export function getFocusableElements(container) {
  if (!container) return [];
  return [...container.querySelectorAll(FOCUSABLE_SELECTOR)].filter((el) => {
    if (el.hidden || el.closest("[hidden]")) return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
    return true;
  });
}

/**
 * Activate a modal dialog focus trap + Escape handler.
 * Captures the opener element and returns a deactivate() function that
 * removes listeners and restores focus to the opener.
 *
 * @param {HTMLElement} panel - The role="dialog" container to trap focus within.
 * @param {{ onEscape?: () => void, initialFocus?: HTMLElement | null }} opts
 * @returns {() => void}
 */
export function activateModal(panel, { onEscape, initialFocus } = {}) {
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const onKeyDown = (e) => {
    if (e.key === "Escape") {
      if (typeof onEscape === "function") {
        e.preventDefault();
        e.stopPropagation();
        onEscape();
      }
      return;
    }
    if (e.key !== "Tab" || !panel) return;
    const focusables = getFocusableElements(panel);
    if (!focusables.length) {
      e.preventDefault();
      panel.focus?.();
      return;
    }
    const active = document.activeElement;
    const idx = focusables.indexOf(active);
    if (idx === -1) {
      e.preventDefault();
      focusables[e.shiftKey ? focusables.length - 1 : 0].focus();
      return;
    }
    if (e.shiftKey && idx === 0) {
      e.preventDefault();
      focusables[focusables.length - 1].focus();
    } else if (!e.shiftKey && idx === focusables.length - 1) {
      e.preventDefault();
      focusables[0].focus();
    }
  };

  document.addEventListener("keydown", onKeyDown, true);

  // Move focus into the dialog
  const target =
    initialFocus && !initialFocus.hidden && !initialFocus.disabled
      ? initialFocus
      : getFocusableElements(panel)[0] || panel;
  if (target && typeof target.focus === "function") {
    if (target === panel && !panel.hasAttribute("tabindex")) {
      panel.setAttribute("tabindex", "-1");
    }
    target.focus();
  }

  let active = true;
  return function deactivate({ restoreFocus = true } = {}) {
    if (!active) return;
    active = false;
    document.removeEventListener("keydown", onKeyDown, true);
    if (restoreFocus && opener && opener.isConnected && typeof opener.focus === "function") {
      opener.focus();
    }
  };
}

/**
 * Wire ArrowLeft / ArrowRight / Home / End keyboard navigation with roving
 * tabindex onto a [role="tablist"] container.
 *
 * @param {HTMLElement} tablist
 * @param {(tabEl: HTMLElement) => void} onActivate
 */
export function bindTablistKeyboard(tablist, onActivate) {
  if (!tablist || tablist.dataset.tablistWired) return;
  tablist.dataset.tablistWired = "1";
  tablist.addEventListener("keydown", (e) => {
    const tabs = [...tablist.querySelectorAll('[role="tab"]:not([hidden]):not([disabled])')];
    if (!tabs.length) return;
    const current = tabs.indexOf(document.activeElement);
    if (current === -1) return;
    const next = nextTabIndex(current, tabs.length, e.key);
    if (next === null) return;
    e.preventDefault();
    const target = tabs[next];
    if (!target) return;
    onActivate(target);
    target.focus();
  });
}

/** Check whether the user prefers reduced motion. */
export function prefersReducedMotion() {
  try {
    return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
  } catch {
    return false;
  }
}
