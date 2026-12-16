/* Landing page bootstrap: hand returning installed-PWA users and hash deep links to the app. */
import { appTarget, isStandalone, shouldEnterApp } from "./landing-route.js";
import { initDemo } from "./landing-demo.js";

if (shouldEnterApp({ standalone: isStandalone(window) })) {
  window.location.replace(appTarget(window.location.search, window.location.hash));
}

initDemo(document);
