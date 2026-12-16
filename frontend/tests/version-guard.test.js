import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CACHE_PREFIX,
  SELF_HEAL_GUARD_KEY,
  buildTargetIdentity,
  clearAppCaches,
  hasVersionMismatch,
  isPlaceholderCommit,
  runVersionGuard,
} from "../js/version-guard.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(__dirname, "..");

function createFakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    raw: map,
  };
}

function createFakeCaches(names = []) {
  const set = new Set(names);
  const deleted = [];
  return {
    async keys() {
      return Array.from(set);
    },
    async delete(k) {
      deleted.push(k);
      return set.delete(k);
    },
    remaining: set,
    deleted,
  };
}

function createFakeVersionFetch(body, status = 200) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    return {
      ok: status >= 200 && status < 300,
      status,
      async json() {
        return body;
      },
    };
  };
  fn.calls = calls;
  return fn;
}

test("isPlaceholderCommit recognizes empty and dev/local/unknown placeholders", () => {
  assert.equal(isPlaceholderCommit(""), true);
  assert.equal(isPlaceholderCommit(null), true);
  assert.equal(isPlaceholderCommit(undefined), true);
  assert.equal(isPlaceholderCommit("dev"), true);
  assert.equal(isPlaceholderCommit("DEV"), true);
  assert.equal(isPlaceholderCommit("local"), true);
  assert.equal(isPlaceholderCommit("unknown"), true);
  assert.equal(isPlaceholderCommit("bd94c05"), false);
  assert.equal(isPlaceholderCommit("a1b2c3d"), false);
});

test("hasVersionMismatch compares versions and non-placeholder commits accurately", () => {
  assert.equal(
    hasVersionMismatch(
      { version: "0.0.1-beta.36", commit: "bd94c05" },
      { version: "0.0.1-beta.36", commit: "bd94c05" }
    ),
    false
  );
  // Different version triggers mismatch even when commits are dev/empty.
  assert.equal(
    hasVersionMismatch(
      { version: "0.0.1-beta.36", commit: "dev" },
      { version: "0.0.1-beta.37", commit: "dev" }
    ),
    true
  );
  assert.equal(
    hasVersionMismatch(
      { version: "0.0.1-beta.36", commit: "" },
      { version: "0.0.1-beta.37", commit: "a1b2c3d" }
    ),
    true
  );
  // Same version with different real commits triggers mismatch.
  assert.equal(
    hasVersionMismatch(
      { version: "0.0.1-beta.37", commit: "aaa1111" },
      { version: "0.0.1-beta.37", commit: "bbb2222" }
    ),
    true
  );
  // Same version when either commit is empty/dev/local does NOT mismatch.
  assert.equal(
    hasVersionMismatch(
      { version: "0.0.1-beta.37", commit: "dev" },
      { version: "0.0.1-beta.37", commit: "bbb2222" }
    ),
    false
  );
  assert.equal(
    hasVersionMismatch(
      { version: "0.0.1-beta.37", commit: "aaa1111" },
      { version: "0.0.1-beta.37", commit: "" }
    ),
    false
  );
  assert.equal(
    hasVersionMismatch(
      { version: "0.0.1-beta.37", commit: "local" },
      { version: "0.0.1-beta.37", commit: "dev" }
    ),
    false
  );
  // Missing or malformed server metadata never triggers mismatch.
  assert.equal(hasVersionMismatch({ version: "0.0.1-beta.37", commit: "aaa1111" }, null), false);
  assert.equal(hasVersionMismatch({ version: "0.0.1-beta.37", commit: "aaa1111" }, {}), false);
  assert.equal(
    hasVersionMismatch({ version: "0.0.1-beta.37", commit: "aaa1111" }, { version: "", commit: "dev" }),
    false
  );
});

test("buildTargetIdentity formats version and non-dev commit cleanly", () => {
  assert.equal(buildTargetIdentity({ version: "0.0.1-beta.37", commit: "abc1234" }), "0.0.1-beta.37+abc1234");
  assert.equal(buildTargetIdentity({ version: "0.0.1-beta.37", commit: "dev" }), "0.0.1-beta.37");
  assert.equal(buildTargetIdentity({ version: "", commit: "abc1234" }), "abc1234");
  assert.equal(buildTargetIdentity({ version: "", commit: "" }), "");
});

test("clearAppCaches deletes only l5s1-* caches", async () => {
  const fakeCaches = createFakeCaches([
    "l5s1-v32-beta36-polish",
    "l5s1-0.0.1-beta.37-aaa1111",
    "other-app-cache",
  ]);
  const deleted = await clearAppCaches(fakeCaches, CACHE_PREFIX);
  assert.deepEqual(deleted.sort(), ["l5s1-0.0.1-beta.37-aaa1111", "l5s1-v32-beta36-polish"]);
  assert.deepEqual(Array.from(fakeCaches.remaining), ["other-app-cache"]);
});

test("runVersionGuard does nothing when offline", async () => {
  const storage = createFakeStorage();
  const fakeCaches = createFakeCaches(["l5s1-old"]);
  const fetchFn = createFakeVersionFetch({ version: "0.0.1-beta.37", commit: "bbb2222" });
  let reloads = 0;

  const res = await runVersionGuard({
    clientVersion: "0.0.1-beta.36",
    clientCommit: "aaa1111",
    isOnline: () => false,
    fetchImpl: fetchFn,
    sessionStorage: storage,
    caches: fakeCaches,
    serviceWorker: null,
    reload: () => {
      reloads++;
    },
  });

  assert.equal(res.action, "skipped-offline");
  assert.equal(fetchFn.calls.length, 0);
  assert.equal(fakeCaches.deleted.length, 0);
  assert.equal(reloads, 0);
  assert.equal(storage.getItem(SELF_HEAL_GUARD_KEY), null);
});

test("runVersionGuard handles /api/version network error and HTTP 500 gracefully", async () => {
  const storage = createFakeStorage();
  let reloads = 0;

  const resErr = await runVersionGuard({
    clientVersion: "0.0.1-beta.36",
    clientCommit: "aaa1111",
    isOnline: () => true,
    fetchImpl: async () => {
      throw new TypeError("Failed to fetch");
    },
    sessionStorage: storage,
    caches: createFakeCaches(["l5s1-old"]),
    serviceWorker: null,
    reload: () => {
      reloads++;
    },
  });
  assert.equal(resErr.action, "fetch-error");
  assert.equal(reloads, 0);

  const res500 = await runVersionGuard({
    clientVersion: "0.0.1-beta.36",
    clientCommit: "aaa1111",
    isOnline: () => true,
    fetchImpl: createFakeVersionFetch({ error: "boom" }, 500),
    sessionStorage: storage,
    caches: createFakeCaches(["l5s1-old"]),
    serviceWorker: null,
    reload: () => {
      reloads++;
    },
  });
  assert.equal(res500.action, "fetch-error");
  assert.equal(reloads, 0);
});

test("runVersionGuard does nothing when client matches server", async () => {
  const storage = createFakeStorage();
  const fakeCaches = createFakeCaches(["l5s1-0.0.1-beta.37-bbb2222"]);
  const fetchFn = createFakeVersionFetch({
    version: "0.0.1-beta.37",
    commit: "bbb2222",
    display: "v0.0.1-beta.37+bbb2222",
  });
  let reloads = 0;

  const res = await runVersionGuard({
    clientVersion: "0.0.1-beta.37",
    clientCommit: "bbb2222",
    isOnline: () => true,
    fetchImpl: fetchFn,
    sessionStorage: storage,
    caches: fakeCaches,
    serviceWorker: null,
    reload: () => {
      reloads++;
    },
  });

  assert.equal(res.action, "ok");
  assert.equal(res.server.display, "v0.0.1-beta.37+bbb2222");
  assert.equal(fetchFn.calls.length, 1);
  assert.equal(fetchFn.calls[0].opts.cache, "no-store");
  assert.equal(fakeCaches.deleted.length, 0);
  assert.equal(reloads, 0);
  assert.equal(storage.getItem(SELF_HEAL_GUARD_KEY), null);
});

test("runVersionGuard self-heals once on mismatch, skips waiting, and loop-guards repeat runs", async () => {
  const storage = createFakeStorage();
  const fakeCaches = createFakeCaches(["l5s1-v32-beta36-polish", "keep-me"]);
  const fetchFn = createFakeVersionFetch({ version: "0.0.1-beta.37", commit: "bbb2222" });

  let updates = 0;
  const posted = [];
  const listeners = new Set();
  const fakeSW = {
    addEventListener(type, fn) {
      if (type === "controllerchange") listeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === "controllerchange") listeners.delete(fn);
    },
    async getRegistrations() {
      return [
        {
          waiting: {
            postMessage(msg) {
              posted.push(msg);
              for (const fn of listeners) fn();
            },
          },
          async update() {
            updates++;
          },
        },
      ];
    },
  };

  let reloads = 0;
  const first = await runVersionGuard({
    clientVersion: "0.0.1-beta.36",
    clientCommit: "aaa1111",
    isOnline: () => true,
    fetchImpl: fetchFn,
    sessionStorage: storage,
    caches: fakeCaches,
    serviceWorker: fakeSW,
    reload: () => {
      reloads++;
    },
    installTimeoutMs: 50,
    controllerTimeoutMs: 50,
  });

  assert.equal(first.action, "reloaded");
  assert.deepEqual(first.deletedCaches, ["l5s1-v32-beta36-polish"]);
  assert.deepEqual(Array.from(fakeCaches.remaining), ["keep-me"]);
  assert.equal(updates, 1);
  assert.deepEqual(posted, [{ type: "SKIP_WAITING" }]);
  assert.equal(first.sw.controllerChanged, true);
  assert.equal(reloads, 1);
  assert.equal(storage.getItem(SELF_HEAL_GUARD_KEY), "0.0.1-beta.37+bbb2222");

  // Second run in the same session MUST NOT loop even if client is still stale.
  const secondCaches = createFakeCaches(["l5s1-still-stale"]);
  const second = await runVersionGuard({
    clientVersion: "0.0.1-beta.36",
    clientCommit: "aaa1111",
    isOnline: () => true,
    fetchImpl: fetchFn,
    sessionStorage: storage,
    caches: secondCaches,
    serviceWorker: fakeSW,
    reload: () => {
      reloads++;
    },
  });

  assert.equal(second.action, "skipped-guard");
  assert.equal(reloads, 1);
  assert.equal(updates, 1);
  assert.equal(secondCaches.deleted.length, 0);
});

test("runVersionGuard waits for installing worker to reach installed then posts SKIP_WAITING", async () => {
  const storage = createFakeStorage();
  const fakeCaches = createFakeCaches(["l5s1-old"]);
  const posted = [];
  let stateListener = null;

  const installingWorker = {
    state: "installing",
    addEventListener(type, fn) {
      if (type === "statechange") stateListener = fn;
    },
    removeEventListener(type, fn) {
      if (type === "statechange" && stateListener === fn) stateListener = null;
    },
    postMessage(msg) {
      posted.push(msg);
    },
  };

  const reg = {
    waiting: null,
    installing: installingWorker,
    async update() {
      setTimeout(() => {
        installingWorker.state = "installed";
        reg.waiting = installingWorker;
        if (stateListener) stateListener();
      }, 10);
    },
  };

  let reloads = 0;
  const res = await runVersionGuard({
    clientVersion: "0.0.1-beta.36",
    clientCommit: "aaa1111",
    serverVersion: { version: "0.0.1-beta.37", commit: "bbb2222" },
    isOnline: () => true,
    sessionStorage: storage,
    caches: fakeCaches,
    serviceWorker: {
      async getRegistrations() {
        return [reg];
      },
    },
    reload: () => {
      reloads++;
    },
    installTimeoutMs: 500,
    controllerTimeoutMs: 10,
  });

  assert.equal(res.action, "reloaded");
  assert.deepEqual(posted, [{ type: "SKIP_WAITING" }]);
  assert.equal(reloads, 1);
});

test("runVersionGuard refuses to reload when sessionStorage is unavailable or throws", async () => {
  let reloads = 0;

  const resNull = await runVersionGuard({
    clientVersion: "0.0.1-beta.36",
    clientCommit: "aaa1111",
    serverVersion: { version: "0.0.1-beta.37", commit: "bbb2222" },
    isOnline: () => true,
    sessionStorage: null,
    caches: createFakeCaches(["l5s1-old"]),
    serviceWorker: null,
    reload: () => {
      reloads++;
    },
  });
  assert.equal(resNull.action, "skipped-no-storage");
  assert.equal(reloads, 0);

  const throwingStorage = {
    getItem() {
      return null;
    },
    setItem() {
      throw new Error("QuotaExceededError");
    },
  };
  const resThrow = await runVersionGuard({
    clientVersion: "0.0.1-beta.36",
    clientCommit: "aaa1111",
    serverVersion: { version: "0.0.1-beta.37", commit: "bbb2222" },
    isOnline: () => true,
    sessionStorage: throwingStorage,
    caches: createFakeCaches(["l5s1-old"]),
    serviceWorker: null,
    reload: () => {
      reloads++;
    },
  });
  assert.equal(resThrow.action, "skipped-no-storage");
  assert.equal(reloads, 0);
});

test("sw.js precaches all frontend js/css files with cache reload and build-derived cache name", () => {
  const swSource = fs.readFileSync(path.join(FRONTEND_DIR, "sw.js"), "utf8");
  assert.match(swSource, /__L5S1_BUILD__/);
  assert.match(swSource, /cache:\s*"reload"/);
  assert.match(swSource, /SKIP_WAITING/);
  assert.match(swSource, /addEventListener\("push"/);
  assert.match(swSource, /addEventListener\("notificationclick"/);

  const jsFiles = fs
    .readdirSync(path.join(FRONTEND_DIR, "js"))
    .filter((f) => f.endsWith(".js"));
  for (const f of jsFiles) {
    assert.ok(swSource.includes(`"/js/${f}"`), `PRECACHE missing /js/${f}`);
  }

  const cssFiles = fs
    .readdirSync(path.join(FRONTEND_DIR, "css"))
    .filter((f) => f.endsWith(".css"));
  for (const f of cssFiles) {
    assert.ok(swSource.includes(`"/css/${f}"`), `PRECACHE missing /css/${f}`);
  }
});
