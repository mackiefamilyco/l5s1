/* DOM-free routing decision for the public landing page (testable with node --test). */

export const APP_PATH = "/app";

/**
 * Decide whether the landing page should hand off to the app shell.
 * The server already sends signed-in sessions and any URL with a query string
 * straight to the app. The only browser-side rule: an installed PWA
 * (standalone) launch always goes to the app, whether or not a session or
 * remembered username exists (sessions are lost on server restart).
 *
 * URL fragments are NOT forwarded: the app has no hash routes, so in-page
 * anchors such as the skip link (#main) and #demo must stay on the landing page.
 */
export function shouldEnterApp({ standalone = false } = {}) {
  return Boolean(standalone);
}

/** Target URL in the app, preserving query and hash. */
export function appTarget(search = "", hash = "") {
  return `${APP_PATH}${search || ""}${hash || ""}`;
}

export function isStandalone(win) {
  try {
    if (win.navigator && win.navigator.standalone === true) return true;
    return Boolean(win.matchMedia && win.matchMedia("(display-mode: standalone)").matches);
  } catch {
    return false;
  }
}
