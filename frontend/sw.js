/* L5S1 service worker — offline shell cache + web push */
const CACHE_PREFIX = "l5s1-";
// Build stamp is injected server-side from internal/version (VERSION + COMMIT).
const CACHE = `${CACHE_PREFIX}__L5S1_BUILD__`;
// "/" is intentionally NOT precached or cached: the server serves the landing
// page to signed-out visitors and the app shell to signed-in users from the
// same URL, so a cached "/" could show the wrong one. "/app" is the app shell.
const APP_SHELL = "/app";
const PRECACHE = [
  APP_SHELL,
  "/css/app.css",
  "/css/polish.css",
  "/js/theme-init.js",
  "/js/theme.js",
  "/js/a11y.js",
  "/js/app.js",
  "/js/api.js",
  "/js/auth.js",
  "/js/patient.js",
  "/js/partner.js",
  "/js/clinician.js",
  "/js/doctor-sheet.js",
  "/js/ios-install.js",
  "/js/profile.js",
  "/js/admin.js",
  "/js/tags.js",
  "/js/tag-groups.js",
  "/js/helpers.js",
  "/js/offline-queue.js",
  "/js/summary-chart.js",
  "/js/summary-graphs.js",
  "/js/dialog.js",
  "/js/notifications.js",
  "/js/push.js",
  "/js/version.js",
  "/js/version-guard.js",
  "/js/register-sw.js",
  "/manifest.webmanifest",
  "/assets/brand/app-icon-192.png",
  "/assets/brand/app-icon-512.png",
];
// Landing extras are precached tolerantly: a failure here must never block a
// service worker update for existing app users.
const PRECACHE_OPTIONAL = [
  "/css/landing.css",
  "/js/landing.js",
  "/js/landing-route.js",
  "/js/landing-demo.js",
  "/privacy",
  "/terms",
];
// Public legal pages: offline navigations must never fall back to the app shell.
const LEGAL_PATHS = ["/privacy", "/terms"];

function isCacheableImage(request, url) {
  if (request.destination === "image") return true;
  if (url.pathname.startsWith("/assets/")) return true;
  return (
    url.pathname === "/favicon.ico" ||
    url.pathname === "/favicon.png" ||
    url.pathname === "/apple-touch-icon.png"
  );
}

function makeRevalidateRequest(request) {
  // Constructing a Request from a navigate-mode request throws TypeError.
  if (request.mode === "navigate") return request;
  try {
    return new Request(request, { cache: "no-cache" });
  } catch {
    return request;
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        // Essential app shell: strict (atomic) so a broken build never activates.
        cache
          .addAll(PRECACHE.map((url) => new Request(url, { cache: "reload" })))
          .then(() =>
            Promise.allSettled(
              PRECACHE_OPTIONAL.map((url) =>
                cache.add(new Request(url, { cache: "reload" }))
              )
            )
          )
      )
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Never cache API or the service worker script itself
  if (url.pathname.startsWith("/api/") || url.pathname === "/sw.js") return;

  // Icons and images: cache-first in the current build cache with network fallback
  if (isCacheableImage(request, url)) {
    event.respondWith(
      caches.open(CACHE).then((cache) =>
        cache.match(request).then((cached) => {
          if (cached) return cached;
          return fetch(request).then((resp) => {
            if (resp.ok) {
              cache.put(request, resp.clone()).catch(() => {});
            }
            return resp;
          });
        })
      )
    );
    return;
  }

  // Navigations, JS, CSS, manifest: network-first with offline cache fallback
  const isNavigation =
    request.mode === "navigate" || request.destination === "document";

  event.respondWith(
    fetch(makeRevalidateRequest(request))
      .then((resp) => {
        // Never cache "/" (landing vs app depends on the session cookie).
        if (resp.ok && !(isNavigation && url.pathname === "/")) {
          const clone = resp.clone();
          caches
            .open(CACHE)
            .then((cache) => cache.put(request, clone))
            .catch(() => {});
        }
        return resp;
      })
      .catch(async () => {
        const cache = await caches.open(CACHE);
        const cached =
          isNavigation && url.pathname === "/" ? null : await cache.match(request);
        if (cached) return cached;
        if (isNavigation && !LEGAL_PATHS.includes(url.pathname)) {
          const shell = await cache.match(APP_SHELL);
          if (shell) return shell;
        }
        return Response.error();
      })
  );
});

/* ——— Web Push ——— */
self.addEventListener("push", (event) => {
  let data = { title: "L5S1", body: "New activity", url: "/" };
  try {
    if (event.data) {
      const parsed = event.data.json();
      data = { ...data, ...parsed };
    }
  } catch {
    try {
      const text = event.data && event.data.text();
      if (text) data.body = text;
    } catch {
      /* ignore */
    }
  }
  const title = data.title || "L5S1";
  const options = {
    body: data.body || "",
    icon: "/assets/brand/app-icon-192.png",
    badge: "/assets/brand/app-icon-192.png",
    tag: data.tag || data.kind || "l5s1",
    renotify: true,
    data: { url: data.url || "/", kind: data.kind || "" },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = (event.notification.data && event.notification.data.url) || "/";
  const target = new URL(path, self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url.startsWith(self.location.origin) && "focus" in client) {
          // Tell the running app which tab to open (?mode=...); no reload needed.
          client.postMessage({ type: "l5s1-open", url: target });
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(target);
      }
    })
  );
});
