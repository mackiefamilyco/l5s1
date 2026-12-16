/**
 * Theme preference management (Auto / Light / Dark).
 * Pure helpers are unit-tested in frontend/tests/theme.test.js.
 */

export const THEME_STORAGE_KEY = "l5s1-theme";
export const TEXT_SIZE_STORAGE_KEY = "l5s1-text-size";

export const THEME_COLORS = {
  light: "#0d9488",
  dark: "#0c1419",
};

/** Normalize a stored or user-supplied preference to "auto" | "light" | "dark". */
export function normalizeThemePref(raw) {
  const v = String(raw || "").trim().toLowerCase();
  if (v === "light" || v === "dark" || v === "auto") return v;
  return "auto";
}

/** Resolve "auto" | "light" | "dark" against the system dark-mode boolean. */
export function resolveTheme(pref, systemPrefersDark) {
  const norm = normalizeThemePref(pref);
  if (norm === "light" || norm === "dark") return norm;
  return systemPrefersDark ? "dark" : "light";
}

/** Return the <meta name="theme-color"> hex value for a resolved theme. */
export function themeColorFor(resolved) {
  return resolved === "dark" ? THEME_COLORS.dark : THEME_COLORS.light;
}

/** Read stored preference from localStorage (defaults to "auto"). */
export function readThemePreference(storage = globalThis?.localStorage) {
  try {
    return normalizeThemePref(storage?.getItem?.(THEME_STORAGE_KEY));
  } catch {
    return "auto";
  }
}

/** Persist preference to localStorage. */
export function writeThemePreference(pref, storage = globalThis?.localStorage) {
  const norm = normalizeThemePref(pref);
  try {
    storage?.setItem?.(THEME_STORAGE_KEY, norm);
  } catch {
    /* ignore storage failures */
  }
  return norm;
}

function systemIsDark() {
  try {
    return Boolean(window.matchMedia?.("(prefers-color-scheme: dark)")?.matches);
  } catch {
    return false;
  }
}

/** Apply theme preference to <html> and <meta name="theme-color">. */
export function applyTheme(pref = readThemePreference()) {
  const norm = normalizeThemePref(pref);
  const resolved = resolveTheme(norm, systemIsDark());
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    if (root) {
      root.dataset.theme = resolved;
      root.dataset.themePref = norm;
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute("content", themeColorFor(resolved));
    }
  }
  return { pref: norm, resolved };
}

/** Save and immediately apply a theme preference. */
export function setThemePreference(pref) {
  const norm = writeThemePreference(pref);
  return applyTheme(norm);
}

/** Normalize a stored or user-supplied text size preference to "normal" | "large". */
export function normalizeTextSizePref(raw) {
  const v = String(raw || "").trim().toLowerCase();
  if (v === "large") return "large";
  return "normal";
}

/** Read stored text size preference from localStorage (defaults to "normal"). */
export function readTextSizePreference(storage = globalThis?.localStorage) {
  try {
    return normalizeTextSizePref(storage?.getItem?.(TEXT_SIZE_STORAGE_KEY));
  } catch {
    return "normal";
  }
}

/** Persist text size preference to localStorage. */
export function writeTextSizePreference(pref, storage = globalThis?.localStorage) {
  const norm = normalizeTextSizePref(pref);
  try {
    storage?.setItem?.(TEXT_SIZE_STORAGE_KEY, norm);
  } catch {
    /* ignore storage failures */
  }
  return norm;
}

/** Apply text size preference to <html>. */
export function applyTextSize(pref = readTextSizePreference()) {
  const norm = normalizeTextSizePref(pref);
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.dataset.textSize = norm;
  }
  return norm;
}

/** Save and immediately apply a text size preference. */
export function setTextSizePreference(pref) {
  const norm = writeTextSizePreference(pref);
  return applyTextSize(norm);
}

let mediaBound = false;

/** Subscribe to prefers-color-scheme changes so "auto" updates live. */
export function initThemeSync(onUpdate) {
  const current = applyTheme();
  applyTextSize();
  if (mediaBound || typeof window === "undefined" || !window.matchMedia) {
    return current;
  }
  mediaBound = true;
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const handler = () => {
    if (readThemePreference() === "auto") {
      const next = applyTheme("auto");
      if (typeof onUpdate === "function") onUpdate(next);
    }
  };
  if (typeof mq.addEventListener === "function") {
    mq.addEventListener("change", handler);
  } else if (typeof mq.addListener === "function") {
    mq.addListener(handler);
  }
  return current;
}
