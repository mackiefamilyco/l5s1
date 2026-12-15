import test from "node:test";
import assert from "node:assert/strict";
import {
  OFFLINE_QUEUE_KEY,
  createOfflineQueue,
  generateClientKey,
  isNetworkFailure,
} from "../js/offline-queue.js";

function createFakeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    raw: map,
  };
}

function fakeResponse(status, body) {
  return {
    status,
    statusText: status === 200 ? "OK" : status === 201 ? "Created" : "Error",
    async text() {
      return body == null ? "" : JSON.stringify(body);
    },
  };
}

test("generateClientKey produces valid unique keys matching server regex", () => {
  const re = /^[A-Za-z0-9_-]{1,64}$/;
  const seen = new Set();
  for (let i = 0; i < 20; i++) {
    const k = generateClientKey();
    assert.match(k, re);
    assert.equal(seen.has(k), false);
    seen.add(k);
  }
});

test("isNetworkFailure distinguishes transport/timeout errors from HTTP errors", () => {
  assert.equal(isNetworkFailure(new TypeError("Failed to fetch")), true);
  const abortErr = new Error("Aborted");
  abortErr.name = "AbortError";
  assert.equal(isNetworkFailure(abortErr), true);
  const httpErr = new Error("Bad Request");
  httpErr.status = 400;
  assert.equal(isNetworkFailure(httpErr), false);
  assert.equal(isNetworkFailure(new Error("generic")), false);
});

test("submitOrQueue sends client_key online and omits created_at when untouched", async () => {
  const storage = createFakeStorage();
  const sent = [];
  const q = createOfflineQueue({
    storage,
    fetchImpl: async (url, opts) => {
      sent.push({ url, body: JSON.parse(opts.body) });
      return fakeResponse(201, { id: 1 });
    },
  });

  const res = await q.submitOrQueue({
    userId: "u-tom",
    painLevel: 4,
    shortNotes: "Morning walk",
    tags: "left,leg",
  });
  assert.equal(res.outcome, "saved");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, "/api/logs");
  assert.match(sent[0].body.client_key, /^[A-Za-z0-9_-]{1,64}$/);
  assert.equal("created_at" in sent[0].body, false);
  assert.equal(q.listPending("u-tom").length, 0);
});

test("offline / TypeError queues entry with fixed created_at and preserves all fields", async () => {
  const storage = createFakeStorage();
  const fixedNow = new Date("2026-12-15T15:04:05.123Z");
  const q = createOfflineQueue({
    storage,
    now: () => fixedNow,
    fetchImpl: async () => {
      throw new TypeError("Failed to fetch");
    },
  });

  const res = await q.submitOrQueue({
    userId: "u-tom",
    painLevel: 0,
    shortNotes: "BP 120/78",
    tags: "bp-ok",
  });

  assert.equal(res.outcome, "queued");
  const pending = q.listPending("u-tom");
  assert.equal(pending.length, 1);
  assert.equal(pending[0].user_id, "u-tom");
  assert.equal(pending[0].client_key, res.clientKey);
  assert.equal(pending[0].payload.pain_level, 0);
  assert.equal(pending[0].payload.short_notes, "BP 120/78");
  assert.equal(pending[0].payload.tags, "bp-ok");
  assert.equal(pending[0].payload.created_at, "2026-12-15T15:04:05Z");
  assert.equal(pending[0].payload.client_key, res.clientKey);
  assert.ok(storage.getItem(OFFLINE_QUEUE_KEY));
});

test("flush sends entries strictly in FIFO order one at a time", async () => {
  const storage = createFakeStorage();
  let tick = 0;
  let online = false;
  let inFlight = 0;
  let maxConcurrent = 0;
  const flushedOrder = [];

  const q = createOfflineQueue({
    storage,
    isOnline: () => online,
    now: () => new Date(Date.UTC(2026, 11, 15, 10, tick++, 0)),
    fetchImpl: async (_url, opts) => {
      inFlight++;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      const body = JSON.parse(opts.body);
      await new Promise((r) => setTimeout(r, 5));
      flushedOrder.push(body.short_notes);
      inFlight--;
      return fakeResponse(201, { id: flushedOrder.length });
    },
  });

  await q.submitOrQueue({ userId: "u-tom", painLevel: 3, shortNotes: "first", tags: "" });
  await q.submitOrQueue({ userId: "u-tom", painLevel: 5, shortNotes: "second", tags: "" });
  await q.submitOrQueue({ userId: "u-tom", painLevel: 7, shortNotes: "third", tags: "" });
  assert.equal(q.listPending("u-tom").length, 3);

  online = true;
  const result = await q.flush("u-tom");
  assert.equal(result.synced, 3);
  assert.equal(result.remaining, 0);
  assert.equal(maxConcurrent, 1);
  assert.deepEqual(flushedOrder, ["first", "second", "third"]);
  assert.equal(q.listPending("u-tom").length, 0);
});

test("duplicate-safe retry reuses exact client_key and treats HTTP 200 as success", async () => {
  const storage = createFakeStorage();
  const seenKeys = [];
  let attempt = 0;

  const q = createOfflineQueue({
    storage,
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      seenKeys.push(body.client_key);
      attempt++;
      if (attempt === 1) {
        const err = new Error("Request timed out");
        err.name = "AbortError";
        throw err;
      }
      // Server already persisted on attempt 1 and replays existing row with HTTP 200
      return fakeResponse(200, { id: 42, client_key: body.client_key });
    },
  });

  const sub = await q.submitOrQueue({
    userId: "u-tom",
    painLevel: 6,
    shortNotes: "retry me",
    tags: "stenosis",
  });
  assert.equal(sub.outcome, "queued");
  assert.equal(q.listPending("u-tom").length, 1);

  const fl = await q.flush("u-tom");
  assert.equal(fl.synced, 1);
  assert.equal(fl.remaining, 0);
  assert.equal(seenKeys.length, 2);
  assert.equal(seenKeys[0], seenKeys[1]);
});

test("permanent 4xx error drops from queue, records server error in failed list, and continues flushing", async () => {
  const storage = createFakeStorage();
  let online = false;
  const q = createOfflineQueue({
    storage,
    isOnline: () => online,
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      if (body.short_notes === "bad") {
        return fakeResponse(400, { error: "created_at cannot be in the future" });
      }
      return fakeResponse(201, { id: 9 });
    },
  });

  const first = await q.submitOrQueue({
    userId: "u-tom",
    painLevel: 4,
    shortNotes: "bad",
    tags: "",
    createdAt: "2099-01-01T00:00:00Z",
  });
  await q.submitOrQueue({ userId: "u-tom", painLevel: 2, shortNotes: "good", tags: "" });

  online = true;
  const fl = await q.flush("u-tom");
  assert.equal(fl.synced, 1);
  assert.equal(fl.remaining, 0);
  assert.equal(fl.newlyFailed.length, 1);
  assert.equal(q.listPending("u-tom").length, 0);

  const failed = q.listFailed("u-tom");
  assert.equal(failed.length, 1);
  assert.equal(failed[0].client_key, first.clientKey);
  assert.equal(failed[0].error, "created_at cannot be in the future");
  assert.equal(failed[0].status, 400);

  assert.equal(q.discardFailed("u-tom", first.clientKey), true);
  assert.equal(q.listFailed("u-tom").length, 0);
});

test("401 keeps queued entries intact and signals authRequired", async () => {
  const storage = createFakeStorage();
  let online = false;
  let fetchCalls = 0;
  const q = createOfflineQueue({
    storage,
    isOnline: () => online,
    fetchImpl: async () => {
      fetchCalls++;
      return fakeResponse(401, { error: "unauthorized" });
    },
  });

  await q.submitOrQueue({ userId: "u-tom", painLevel: 4, shortNotes: "a", tags: "" });
  await q.submitOrQueue({ userId: "u-tom", painLevel: 5, shortNotes: "b", tags: "" });

  online = true;
  const fl = await q.flush("u-tom");
  assert.equal(fl.authRequired, true);
  assert.equal(fl.synced, 0);
  assert.equal(fl.remaining, 2);
  assert.equal(fetchCalls, 1); // stops immediately on 401
  assert.equal(q.listPending("u-tom").length, 2);
  assert.equal(q.listFailed("u-tom").length, 0);
});

test("other-user entries are strictly skipped during list, flush, and discard", async () => {
  const storage = createFakeStorage();
  let online = false;
  const sentNotes = [];

  const q = createOfflineQueue({
    storage,
    isOnline: () => online,
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      sentNotes.push(body.short_notes);
      return fakeResponse(201, { id: 1 });
    },
  });

  const tomEntry = await q.submitOrQueue({
    userId: "u-tom",
    painLevel: 5,
    shortNotes: "tom-only",
    tags: "",
  });
  await q.submitOrQueue({
    userId: "u-jess",
    painLevel: 2,
    shortNotes: "jess-only",
    tags: "",
  });

  assert.equal(q.listPending("u-tom").length, 1);
  assert.equal(q.listPending("u-jess").length, 1);

  online = true;
  const flJess = await q.flush("u-jess");
  assert.equal(flJess.synced, 1);
  assert.equal(flJess.remaining, 0);
  assert.deepEqual(sentNotes, ["jess-only"]);

  // Tom's entry is still untouched
  assert.equal(q.listPending("u-tom").length, 1);
  assert.equal(q.listPending("u-tom")[0].client_key, tomEntry.clientKey);
});
