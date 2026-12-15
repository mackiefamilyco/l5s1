/**
 * Pure, DOM-free offline check-in queue + FIFO flush controller.
 * Persists queued and permanently-failed entries in a versioned storage key,
 * scoped strictly by user_id so one user's entries are never flushed or shown
 * under another user's session.
 */

export const OFFLINE_QUEUE_KEY = "l5s1.offlineQueue.v1";
const DEFAULT_TIMEOUT_MS = 15000;

/**
 * Generate a client_key matching backend ^[A-Za-z0-9_-]{1,64}$.
 * Uses Web Crypto UUID (or getRandomValues fallback), never Math.random.
 */
export function generateClientKey() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") {
    return c.randomUUID();
  }
  if (c && typeof c.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  // Last-resort deterministic-free fallback (only if crypto is absent)
  return `k_${Date.now().toString(36)}_${performanceNowHex()}`;
}

function performanceNowHex() {
  const t = typeof globalThis.performance?.now === "function"
    ? Math.floor(globalThis.performance.now() * 1000)
    : Date.now();
  return Math.abs(t).toString(36);
}

/** True when an error represents an offline / transport / timeout failure (not an HTTP response). */
export function isNetworkFailure(err) {
  if (!err || err.status != null) return false;
  if (err.isNetworkError === true) return true;
  if (err.name === "AbortError" || err.name === "TimeoutError") return true;
  return err instanceof TypeError;
}

function emptyState() {
  return { version: 1, pending: [], failed: [] };
}

function safeReadState(storage, key) {
  if (!storage || typeof storage.getItem !== "function") return emptyState();
  try {
    const raw = storage.getItem(key);
    if (!raw) return emptyState();
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return emptyState();
    return {
      version: 1,
      pending: Array.isArray(parsed.pending) ? parsed.pending : [],
      failed: Array.isArray(parsed.failed) ? parsed.failed : [],
    };
  } catch {
    return emptyState();
  }
}

function safeWriteState(storage, key, state) {
  if (!storage || typeof storage.setItem !== "function") return;
  try {
    storage.setItem(
      key,
      JSON.stringify({
        version: 1,
        pending: state.pending,
        failed: state.failed,
      })
    );
  } catch {
    /* quota or private mode */
  }
}

function toRFC3339UTC(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Create an offline queue instance.
 * @param {{
 *   storage?: { getItem: (k: string) => string|null, setItem: (k: string, v: string) => void },
 *   storageKey?: string,
 *   fetchImpl?: typeof fetch,
 *   now?: () => Date,
 *   isOnline?: () => boolean,
 *   timeoutMs?: number,
 * }} [opts]
 */
export function createOfflineQueue(opts = {}) {
  const storage = opts.storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  const storageKey = opts.storageKey || OFFLINE_QUEUE_KEY;
  const fetchImpl = opts.fetchImpl ?? ((...args) => fetch(...args));
  const now = opts.now ?? (() => new Date());
  const isOnline = opts.isOnline ?? (() => true);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let flushing = false;

  async function postLog(payload) {
    if (!isOnline()) {
      const err = new Error("Offline");
      err.isNetworkError = true;
      throw err;
    }
    const ctrl = typeof AbortController === "function" && timeoutMs > 0 ? new AbortController() : null;
    let timer = null;
    if (ctrl) {
      timer = setTimeout(() => ctrl.abort(), timeoutMs);
    }
    try {
      const res = await fetchImpl("/api/logs", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      const text = typeof res.text === "function" ? await res.text() : "";
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
      const status = Number(res.status) || 0;
      const ok = status === 200 || status === 201;
      const error = (data && data.error) || res.statusText || "request failed";
      return { ok, status, data, error };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  function listPending(userId) {
    if (!userId) return [];
    const uid = String(userId);
    return safeReadState(storage, storageKey).pending.filter((it) => it && it.user_id === uid);
  }

  function listFailed(userId) {
    if (!userId) return [];
    const uid = String(userId);
    return safeReadState(storage, storageKey).failed.filter((it) => it && it.user_id === uid);
  }

  function enqueueItem(item) {
    const state = safeReadState(storage, storageKey);
    const exists = state.pending.some(
      (p) => p && p.user_id === item.user_id && p.client_key === item.client_key
    );
    if (!exists) {
      state.pending.push(item);
      safeWriteState(storage, storageKey, state);
    }
    return item;
  }

  function discardFailed(userId, clientKey) {
    if (!userId || !clientKey) return false;
    const uid = String(userId);
    const state = safeReadState(storage, storageKey);
    const before = state.failed.length;
    state.failed = state.failed.filter(
      (f) => !(f && f.user_id === uid && f.client_key === clientKey)
    );
    if (state.failed.length !== before) {
      safeWriteState(storage, storageKey, state);
      return true;
    }
    return false;
  }

  /**
   * Submit a check-in with a client_key; on network/offline/timeout error,
   * persist it to the local queue with created_at fixed to the tap-Save moment.
   */
  async function submitOrQueue({ userId, painLevel, shortNotes, tags, createdAt, clientKey }) {
    const uid = String(userId || "");
    const key = clientKey || generateClientKey();
    const tappedAt = toRFC3339UTC(now());
    const wirePayload = {
      pain_level: painLevel,
      short_notes: shortNotes,
      tags,
      client_key: key,
    };
    if (createdAt) {
      wirePayload.created_at = createdAt;
    }
    try {
      const res = await postLog(wirePayload);
      if (res.ok) {
        return { outcome: "saved", status: res.status, data: res.data, clientKey: key };
      }
      return { outcome: "error", status: res.status, error: res.error, clientKey: key };
    } catch (err) {
      if (isNetworkFailure(err) && uid) {
        const queuedPayload = {
          pain_level: painLevel,
          short_notes: shortNotes,
          tags,
          created_at: createdAt || tappedAt,
          client_key: key,
        };
        const item = enqueueItem({
          user_id: uid,
          client_key: key,
          queued_at: tappedAt,
          payload: queuedPayload,
        });
        return { outcome: "queued", item, clientKey: key };
      }
      throw err;
    }
  }

  /**
   * Flush pending entries for `userId` strictly in FIFO order, one at a time.
   * Never touches entries queued by another user.
   * - 200 / 201: success -> drop from queue
   * - 401: keep in queue, stop flush, return authRequired: true
   * - Other 4xx: permanent -> drop from queue, add to failed list with server message, continue
   * - 5xx / network error: keep in queue, stop flush (preserving order)
   */
  async function flush(userId) {
    if (!userId) {
      return { synced: 0, remaining: 0, authRequired: false, newlyFailed: [], skipped: false };
    }
    const uid = String(userId);
    if (flushing) {
      return {
        synced: 0,
        remaining: listPending(uid).length,
        authRequired: false,
        newlyFailed: [],
        skipped: true,
      };
    }
    flushing = true;
    let synced = 0;
    let authRequired = false;
    const newlyFailed = [];
    try {
      const snapshot = listPending(uid);
      for (const item of snapshot) {
        let res;
        try {
          res = await postLog(item.payload);
        } catch (err) {
          if (isNetworkFailure(err)) {
            break;
          }
          break;
        }
        if (res.ok) {
          const state = safeReadState(storage, storageKey);
          state.pending = state.pending.filter(
            (p) => !(p && p.user_id === uid && p.client_key === item.client_key)
          );
          safeWriteState(storage, storageKey, state);
          synced++;
        } else if (res.status === 401) {
          authRequired = true;
          break;
        } else if (res.status >= 400 && res.status < 500) {
          const state = safeReadState(storage, storageKey);
          state.pending = state.pending.filter(
            (p) => !(p && p.user_id === uid && p.client_key === item.client_key)
          );
          const failedEntry = {
            ...item,
            status: res.status,
            error: res.error,
            failed_at: toRFC3339UTC(now()),
          };
          state.failed.push(failedEntry);
          safeWriteState(storage, storageKey, state);
          newlyFailed.push(failedEntry);
        } else {
          // 5xx or unexpected status: retry later in order
          break;
        }
      }
      return {
        synced,
        remaining: listPending(uid).length,
        authRequired,
        newlyFailed,
        skipped: false,
      };
    } finally {
      flushing = false;
    }
  }

  return {
    listPending,
    listFailed,
    discardFailed,
    submitOrQueue,
    flush,
  };
}
