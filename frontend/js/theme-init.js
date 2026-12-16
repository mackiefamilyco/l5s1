/* Pre-paint theme & text-size initializer — loaded synchronously in <head> (no inline script for CSP). */
(function initThemePrePaint() {
  var STORAGE_KEY = "l5s1-theme";
  var TEXT_SIZE_KEY = "l5s1-text-size";
  var LIGHT_COLOR = "#0d9488";
  var DARK_COLOR = "#0c1419";
  var pref = "auto";
  var textSize = "normal";
  try {
    var stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === "light" || stored === "dark" || stored === "auto") {
      pref = stored;
    }
    var storedSize = window.localStorage.getItem(TEXT_SIZE_KEY);
    if (storedSize === "large" || storedSize === "normal") {
      textSize = storedSize;
    }
  } catch {
    /* private mode or storage unavailable */
  }
  var prefersDark = false;
  try {
    prefersDark = Boolean(
      window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
    );
  } catch {
    /* ignore */
  }
  var resolved = pref === "auto" ? (prefersDark ? "dark" : "light") : pref;
  var root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.themePref = pref;
  root.dataset.textSize = textSize;
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", resolved === "dark" ? DARK_COLOR : LIGHT_COLOR);
  }
})();
