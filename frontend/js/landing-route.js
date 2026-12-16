/* DOM-free routing decision for the public landing page (testable with node --test). */

export const LAST_USERNAME_KEY = "l5s1-last-username";
export const APP_PATH = "/app";

/**
 * Decide whether the landing page should hand off to the app shell.
 * The server already sends signed-in sessions and any URL with a query string
 * straight to the app; this covers what only the browser can see.
 *
 * - hash present  -> deep link, go to app
 * - installed PWA (standalone) AND a returning user -> go to app
 */
export function shouldEnterApp({ standalone = false, hasLastUsername = false, hash = "" } = {}) {
  if (hash && hash !== "#") return true;
  return Boolean(standalone && hasLastUsername);
}

/** Target URL in the app, preserving query and hash. */
export function appTarget(search = "", hash = "") {
  return `${APP_PATH}${search || ""}${hash || ""}`;
}

export function readHasLastUsername(storage) {
  try {
    return Boolean(storage && storage.getItem(LAST_USERNAME_KEY));
  } catch {
    return false;
  }
}

export function isStandalone(win) {
  try {
    if (win.navigator && win.navigator.standalone === true) return true;
    return Boolean(win.matchMedia && win.matchMedia("(display-mode: standalone)").matches);
  } catch {
    return false;
  }
}
