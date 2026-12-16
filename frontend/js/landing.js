/* Landing page bootstrap: hand returning installed-PWA users and hash deep links to the app. */
import {
  appTarget,
  isStandalone,
  readHasLastUsername,
  shouldEnterApp,
} from "./landing-route.js";

let storage = null;
try {
  storage = window.localStorage;
} catch {
  storage = null;
}

if (
  shouldEnterApp({
    standalone: isStandalone(window),
    hasLastUsername: readHasLastUsername(storage),
    hash: window.location.hash,
  })
) {
  window.location.replace(appTarget(window.location.search, window.location.hash));
}
