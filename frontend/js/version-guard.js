/**
 * Pure, DOM-free startup version guard for the PWA.
 *
 * Compares the loaded client bundle's APP_VERSION / APP_COMMIT against
 * GET /api/version. When online and mismatched, clears only l5s1-* entries in
 * CacheStorage, asks the service worker to update and skip waiting, and reloads
 * at most once per session (guarded via sessionStorage).
 *
 * Never touches localStorage (offline queue, theme, remembered username),
 * IndexedDB, cookies, or sign-in / passkey state.
 */

export const CACHE_PREFIX = "l5s1-";
export const SELF_HEAL_GUARD_KEY = "l5s1.swSelfHeal.v1";

const DEFAULT_INSTALL_TIMEOUT_MS = 3000;
const DEFAULT_CONTROLLER_TIMEOUT_MS = 1500;

function trimStr(val) {
  return typeof val === "string" ? val.trim() : "";
}

/** True for empty or non-authoritative local/dev commit placeholders. */
export function isPlaceholderCommit(commit) {
  const c = trimStr(commit).toLowerCase();
  return !c || c === "dev" || c === "local" || c === "unknown";
}

/**
 * Determine whether client and server build identities meaningfully differ.
 * - Compares version strings when both are non-empty.
 * - Compares commit SHAs only when both are non-empty, non-placeholder values.
 * - Returns false when server metadata is missing/unusable.
 */
export function hasVersionMismatch(client, server) {
  if (!client || !server || typeof server !== "object") return false;
  const cv = trimStr(client.version);
  const sv = trimStr(server.version);
  const cc = trimStr(client.commit);
  const sc = trimStr(server.commit);

  if (!sv && isPlaceholderCommit(sc)) return false;

  if (cv && sv && cv !== sv) return true;
  if (!isPlaceholderCommit(cc) && !isPlaceholderCommit(sc) && cc !== sc) {
    return true;
  }
  return false;
}

/** Build a compact string representing the target server build for the guard flag. */
export function buildTargetIdentity(server) {
  if (!server || typeof server !== "object") return "";
  const sv = trimStr(server.version);
  const sc = trimStr(server.commit);
  if (sv && !isPlaceholderCommit(sc)) return `${sv}+${sc}`;
  if (sv) return sv;
  if (!isPlaceholderCommit(sc)) return sc;
  return "";
}

function safeGetSessionStorage() {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function safeReadGuard(storage, key) {
  if (!storage || typeof storage.getItem !== "function") {
    return { ok: false, value: "" };
  }
  try {
    const raw = storage.getItem(key);
    return { ok: true, value: raw ? String(raw) : "" };
  } catch {
    return { ok: false, value: "" };
  }
}

function safeWriteGuard(storage, key, value) {
  if (!storage || typeof storage.setItem !== "function") return false;
  try {
    storage.setItem(key, String(value));
    return true;
  } catch {
    return false;
  }
}

/** Delete only CacheStorage buckets matching prefix (defaults to "l5s1-"). */
export async function clearAppCaches(cachesApi, prefix = CACHE_PREFIX) {
  if (!cachesApi || typeof cachesApi.keys !== "function" || typeof cachesApi.delete !== "function") {
    return [];
  }
  let keys;
  try {
    keys = await cachesApi.keys();
  } catch {
    return [];
  }
  if (!Array.isArray(keys)) return [];
  const targets = keys.filter((k) => typeof k === "string" && k.startsWith(prefix));
  const deleted = [];
  await Promise.all(
    targets.map(async (k) => {
      try {
        await cachesApi.delete(k);
        deleted.push(k);
      } catch {
        /* ignore individual cache deletion errors */
      }
    })
  );
  return deleted;
}

function waitForInstalled(worker, timeoutMs) {
  if (!worker) return Promise.resolve(null);
  if (worker.state === "installed") return Promise.resolve(worker);
  if (worker.state === "activated" || worker.state === "redundant") {
    return Promise.resolve(null);
  }
  if (typeof worker.addEventListener !== "function") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    const finish = (result) => {
      if (done) return;
      done = true;
      if (timer !== null) clearTimeout(timer);
      if (typeof worker.removeEventListener === "function") {
        worker.removeEventListener("statechange", onState);
      }
      resolve(result);
    };
    const onState = () => {
      if (worker.state === "installed") {
        finish(worker);
      } else if (worker.state === "activated" || worker.state === "redundant") {
        finish(null);
      }
    };
    worker.addEventListener("statechange", onState);
    if (timeoutMs > 0) {
      timer = setTimeout(() => finish(null), timeoutMs);
    } else {
      finish(null);
    }
  });
}

function waitForControllerChange(swContainer, trigger, timeoutMs) {
  if (!swContainer || typeof swContainer.addEventListener !== "function") {
    trigger();
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    const finish = (changed) => {
      if (done) return;
      done = true;
      if (timer !== null) clearTimeout(timer);
      if (typeof swContainer.removeEventListener === "function") {
        swContainer.removeEventListener("controllerchange", onChange);
      }
      resolve(changed);
    };
    const onChange = () => finish(true);
    swContainer.addEventListener("controllerchange", onChange);
    try {
      trigger();
    } catch {
      finish(false);
      return;
    }
    if (timeoutMs > 0) {
      timer = setTimeout(() => finish(false), timeoutMs);
    } else {
      finish(false);
    }
  });
}

/** Trigger registration.update() and ask any waiting worker to SKIP_WAITING. */
export async function refreshServiceWorker(swContainer, opts = {}) {
  const installTimeoutMs = opts.installTimeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS;
  const controllerTimeoutMs = opts.controllerTimeoutMs ?? DEFAULT_CONTROLLER_TIMEOUT_MS;
  const result = { updated: false, skippedWaiting: false, controllerChanged: false };

  if (!swContainer) return result;

  let regs = [];
  try {
    if (typeof swContainer.getRegistrations === "function") {
      const list = await swContainer.getRegistrations();
      if (Array.isArray(list)) regs = list.filter(Boolean);
    } else if (typeof swContainer.getRegistration === "function") {
      const reg = await swContainer.getRegistration();
      if (reg) regs = [reg];
    }
  } catch {
    return result;
  }

  for (const reg of regs) {
    if (typeof reg.update === "function") {
      try {
        await reg.update();
        result.updated = true;
      } catch {
        /* continue even if update check rejects */
      }
    }

    let waiting = reg.waiting || null;
    if (!waiting && reg.installing) {
      const installed = await waitForInstalled(reg.installing, installTimeoutMs);
      waiting = reg.waiting || installed;
    }

    if (waiting && typeof waiting.postMessage === "function") {
      result.skippedWaiting = true;
      const changed = await waitForControllerChange(
        swContainer,
        () => waiting.postMessage({ type: "SKIP_WAITING" }),
        controllerTimeoutMs
      );
      if (changed) result.controllerChanged = true;
    }
  }

  return result;
}

/**
 * Check client build identity against /api/version and self-heal once per session
 * if a mismatch is detected while online.
 *
 * @param {{
 *   clientVersion: string,
 *   clientCommit: string,
 *   serverVersion?: { version?: string, commit?: string, display?: string, build_time?: string } | null,
 *   isOnline?: () => boolean,
 *   fetchImpl?: typeof fetch,
 *   sessionStorage?: { getItem: (k: string) => string|null, setItem: (k: string, v: string) => void } | null,
 *   caches?: { keys: () => Promise<string[]>, delete: (k: string) => Promise<boolean> } | null,
 *   serviceWorker?: object | null,
 *   reload?: () => void,
 *   guardKey?: string,
 *   cachePrefix?: string,
 *   installTimeoutMs?: number,
 *   controllerTimeoutMs?: number,
 * }} opts
 */
export async function runVersionGuard(opts = {}) {
  const clientVersion = opts.clientVersion ?? "";
  const clientCommit = opts.clientCommit ?? "";
  const isOnline =
    opts.isOnline ??
    (() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  const fetchImpl = opts.fetchImpl ?? ((...args) => fetch(...args));
  const sessionStore =
    opts.sessionStorage !== undefined ? opts.sessionStorage : safeGetSessionStorage();
  const cachesApi =
    opts.caches !== undefined
      ? opts.caches
      : typeof caches !== "undefined"
        ? caches
        : null;
  const swContainer =
    opts.serviceWorker !== undefined
      ? opts.serviceWorker
      : typeof navigator !== "undefined"
        ? navigator.serviceWorker
        : null;
  const reload =
    opts.reload ??
    (() => {
      if (typeof window !== "undefined" && window.location) {
        window.location.reload();
      }
    });
  const guardKey = opts.guardKey || SELF_HEAL_GUARD_KEY;
  const cachePrefix = opts.cachePrefix || CACHE_PREFIX;

  if (!isOnline()) {
    return { action: "skipped-offline", server: null, deletedCaches: [] };
  }

  let server = opts.serverVersion ?? null;
  if (!server) {
    try {
      const res = await fetchImpl("/api/version", {
        credentials: "include",
        cache: "no-store",
      });
      if (!res || !res.ok) {
        return { action: "fetch-error", server: null, deletedCaches: [] };
      }
      server = await res.json();
    } catch {
      return { action: "fetch-error", server: null, deletedCaches: [] };
    }
  }

  if (!server || typeof server !== "object") {
    return { action: "fetch-error", server: null, deletedCaches: [] };
  }

  const client = { version: clientVersion, commit: clientCommit };
  if (!hasVersionMismatch(client, server)) {
    return { action: "ok", server, deletedCaches: [] };
  }

  const guard = safeReadGuard(sessionStore, guardKey);
  if (!guard.ok) {
    // Without a working sessionStorage guard, never reload (prevents infinite loops).
    return { action: "skipped-no-storage", server, deletedCaches: [] };
  }
  if (guard.value !== "") {
    return { action: "skipped-guard", server, deletedCaches: [] };
  }

  const target = buildTargetIdentity(server) || "1";
  if (!safeWriteGuard(sessionStore, guardKey, target)) {
    return { action: "skipped-no-storage", server, deletedCaches: [] };
  }

  const deletedCaches = await clearAppCaches(cachesApi, cachePrefix);
  const sw = await refreshServiceWorker(swContainer, {
    installTimeoutMs: opts.installTimeoutMs,
    controllerTimeoutMs: opts.controllerTimeoutMs,
  });

  reload();
  return { action: "reloaded", server, deletedCaches, sw };
}
