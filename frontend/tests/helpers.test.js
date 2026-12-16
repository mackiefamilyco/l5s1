import test from "node:test";
import assert from "node:assert/strict";
import {
  autoOpenPatientId,
  buildShareSummaryText,
  buildSystemTagPackMap,
  calendarDateInput,
  canEditObservation,
  canWriteObservation,
  catalogSignature,
  classifyPasskeyError,
  describeRoleChange,
  formatCalendarDate,
  formatNotificationBody,
  formatPushStatusLine,
  isValidPainSelection,
  localDatetimeToUTCISO,
  packLabelForTag,
  painAriaLabel,
  painBand,
  painLabel,
  painReadoutText,
  painWordLabel,
  parseModeFromUrl,
  parseModeParam,
  pickMostRecentEntry,
  runExclusive,
  sanitizeStoredUsername,
  stripModeQuery,
  toLocalDatetimeMinute,
} from "../js/helpers.js";

test("parseModeParam accepts known modes only", () => {
  assert.equal(parseModeParam("?mode=partner"), "partner");
  assert.equal(parseModeParam("?mode=PATIENT"), "patient");
  assert.equal(parseModeParam("?x=1&mode=clinician"), "clinician");
  assert.equal(parseModeParam("?mode=admin"), null);
  assert.equal(parseModeParam("?mode=%3Cscript%3E"), null);
  assert.equal(parseModeParam(""), null);
  assert.equal(parseModeParam(undefined), null);
});

test("parseModeFromUrl handles relative and absolute URLs", () => {
  assert.equal(parseModeFromUrl("/?mode=partner"), "partner");
  assert.equal(parseModeFromUrl("https://l5s1.com/?mode=patient#x"), "patient");
  assert.equal(parseModeFromUrl("/"), null);
});

test("stripModeQuery removes only mode", () => {
  assert.equal(stripModeQuery("?mode=partner", "/"), "/");
  assert.equal(stripModeQuery("?a=1&mode=partner", "/app", "#h"), "/app?a=1#h");
});

for (const tz of ["America/Phoenix", "America/Los_Angeles", "Pacific/Auckland"]) {
  test(`calendar date stays the same day in ${tz}`, () => {
    const prev = process.env.TZ;
    process.env.TZ = tz;
    try {
      assert.equal(calendarDateInput("2026-12-10T00:00:00Z"), "2026-12-10");
      assert.equal(calendarDateInput("2026-12-10T00:00:00.000Z"), "2026-12-10");
      assert.equal(calendarDateInput("nope"), "");
      assert.equal(formatCalendarDate("2026-12-10T00:00:00Z", "en-US"), "12/10/2026");
      // The naive local conversion is what caused the bug in US zones:
      if (tz !== "Pacific/Auckland") {
        assert.equal(new Date("2026-12-10T00:00:00Z").getDate(), 9);
      }
    } finally {
      if (prev === undefined) delete process.env.TZ;
      else process.env.TZ = prev;
    }
  });
}

test("catalogSignature changes only when the catalog changes", () => {
  const a = { groups: [{ key: "general", tags: [{ key: "left", label: "Left" }] }] };
  const same = JSON.parse(JSON.stringify(a));
  assert.equal(catalogSignature(a), catalogSignature(same));
  const b = { groups: [{ key: "general", tags: [{ key: "left", label: "Left" }, { key: "right" }] }] };
  assert.notEqual(catalogSignature(a), catalogSignature(b));
  const withFav = { ...a, favorite_tags: ["left"] };
  assert.notEqual(catalogSignature(a), catalogSignature(withFav));
  assert.equal(catalogSignature(null), "");
});

test("runExclusive ignores re-entrant calls and resets after failure", async () => {
  const state = { busy: false };
  let calls = 0;
  let release;
  const gate = new Promise((r) => (release = r));
  const first = runExclusive(state, async () => {
    calls++;
    await gate;
  });
  assert.equal(await runExclusive(state, async () => calls++), undefined);
  release();
  await first;
  assert.equal(calls, 1);
  await assert.rejects(runExclusive(state, async () => { throw new Error("x"); }));
  assert.equal(state.busy, false);
  await runExclusive(state, async () => calls++);
  assert.equal(calls, 2);
});

test("partner helpers", () => {
  assert.equal(autoOpenPatientId([{ patient_id: "p1" }]), "p1");
  assert.equal(autoOpenPatientId([{ patient_id: "p1" }, { patient_id: "p2" }]), null);
  assert.equal(autoOpenPatientId([]), null);
  assert.equal(canWriteObservation({ can_write: true }), true);
  assert.equal(canWriteObservation({ can_write: false }), false);
  assert.equal(canWriteObservation(null), false);
});

test("buildShareSummaryText includes all period observations beyond 8 and handles pain_count", () => {
  const observations = Array.from({ length: 12 }, (_, i) => ({
    created_at: `2026-12-${String(i + 1).padStart(2, "0")}T12:00:00Z`,
    author_name: "Jessica",
    short_notes: `Note number ${i + 1}`,
  }));
  const text = buildShareSummaryText(
    {
      patient_name: "Tom",
      since: "2026-12-01T00:00:00Z",
      since_source: "last_visit",
      until: "2026-12-15T00:00:00Z",
      pack_filter_label: "Stenosis / spine",
      count: 15,
      pain_count: 12,
      avg_pain: 4.5,
      min_pain: 2,
      max_pain: 8,
      observation_count: 12,
      tag_groups: [{ label: "General", tags: [{ key: "left", count: 5 }] }],
      observations,
    },
    (k) => (k === "left" ? "Left" : k),
    "en-US",
  );
  assert.match(text, /L5S1 visit summary — Tom/);
  assert.match(text, /Focus: Stenosis \/ spine/);
  assert.match(text, /Pain readings: 12 · Avg pain: 4\.5 · Range: 2–8/);
  assert.match(text, /General: Left \(5\)/);
  assert.match(text, /Note number 1\b/);
  assert.match(text, /Note number 9\b/);
  assert.match(text, /Note number 12\b/);

  const zeroPain = buildShareSummaryText({
    patient_name: "Tom",
    count: 3,
    pain_count: 0,
    avg_pain: 0,
    min_pain: 0,
    max_pain: 0,
  });
  assert.match(zeroPain, /Entries: 3 · No pain readings/);
  assert.equal(buildShareSummaryText(null), "");
});

test("sanitizeStoredUsername keeps clean usernames and rejects tokens/whitespace", () => {
  assert.equal(sanitizeStoredUsername("  Tom  "), "tom");
  assert.equal(sanitizeStoredUsername("jessica.m"), "jessica.m");
  assert.equal(sanitizeStoredUsername("Bearer abc123"), "");
  assert.equal(sanitizeStoredUsername("token:secret"), "");
  assert.equal(sanitizeStoredUsername(""), "");
  assert.equal(sanitizeStoredUsername("a".repeat(65)), "");
});

test("classifyPasskeyError returns calm messages for cancel/NotAllowedError", () => {
  const err = new Error("The operation either timed out or was not allowed.");
  err.name = "NotAllowedError";
  const msg = classifyPasskeyError(err, "discoverable");
  assert.match(msg, /cancelled|no matching passkey/i);
  assert.match(msg, /username instead/i);

  const abort = { name: "AbortError", message: "aborted" };
  assert.match(classifyPasskeyError(abort, "username"), /cancelled/i);
  assert.match(classifyPasskeyError(abort, "register"), /cancelled/i);

  assert.equal(classifyPasskeyError(new Error("server unavailable"), "discoverable"), "server unavailable");
});

test("formatPushStatusLine renders per-device on/off and total count", () => {
  assert.equal(
    formatPushStatusLine({ enabled: true, subscribed: true, total: 1 }),
    "This device: on, 1 device total",
  );
  assert.equal(
    formatPushStatusLine({ enabled: true, subscribed: true, total: 3 }),
    "This device: on, 3 devices total",
  );
  assert.equal(
    formatPushStatusLine({ enabled: true, subscribed: false, total: 2 }),
    "This device: off, 2 devices total",
  );
  assert.equal(
    formatPushStatusLine({ enabled: true, subscribed: false, subscription_count: 0 }),
    "This device: off, 0 devices total",
  );
  assert.match(formatPushStatusLine({ enabled: false }), /not available/i);
});

test("buildSystemTagPackMap and packLabelForTag resolve system and custom tag packs", () => {
  const packs = [
    { key: "general", label: "General", tag_keys: ["left", "right"] },
    { key: "heart", label: "Heart", tag_keys: ["bp-high"] },
  ];
  const map = buildSystemTagPackMap(packs);
  assert.equal(packLabelForTag({ key: "bp-high", is_system: true }, packs, map), "Heart");
  assert.equal(packLabelForTag({ key: "mystery", is_system: true }, packs, map), "Unassigned (More)");
  assert.equal(packLabelForTag({ key: "custom-a", is_system: false, pack_key: "heart" }, packs, map), "Heart");
  assert.equal(packLabelForTag({ key: "custom-b", is_system: false, pack_key: null }, packs, map), "None (More)");
  assert.equal(packLabelForTag({ key: "custom-c", is_system: false, pack_key: "" }, packs, map), "None (More)");
});

test("describeRoleChange marks admin grant/revoke as danger", () => {
  const promote = describeRoleChange("Tom", "patient", "admin");
  assert.equal(promote.variant, "danger");
  assert.match(promote.title, /Make admin/i);

  const demote = describeRoleChange("Tom", "admin", "patient");
  assert.equal(demote.variant, "danger");
  assert.match(demote.title, /Remove admin/i);

  const lateral = describeRoleChange("Jessica", "patient", "partner");
  assert.equal(lateral.variant, "primary");
  assert.match(lateral.title, /partner/i);
});

test("pain helpers handle 0 as Check-in and classify 1-10 bands", () => {
  assert.equal(painBand(0), "none");
  assert.equal(painBand(null), "none");
  assert.equal(painBand(1), "low");
  assert.equal(painBand(3), "low");
  assert.equal(painBand(4), "mid");
  assert.equal(painBand(6), "mid");
  assert.equal(painBand(7), "high");
  assert.equal(painBand(10), "high");

  assert.equal(painLabel(0), "Check-in");
  assert.equal(painLabel(1), "Pain 1");
  assert.equal(painLabel(10), "Pain 10");

  assert.equal(painReadoutText(null), "—");
  assert.equal(painReadoutText(0), "No pain");
  assert.equal(painReadoutText(5), "5");

  assert.equal(isValidPainSelection(0), true);
  assert.equal(isValidPainSelection(1), true);
  assert.equal(isValidPainSelection(10), true);
  assert.equal(isValidPainSelection(null), false);
  assert.equal(isValidPainSelection(-1), false);
  assert.equal(isValidPainSelection(11), false);
  assert.equal(isValidPainSelection(5.5), false);
});

test("formatNotificationBody turns legacy Pain 0 into Check-in", () => {
  assert.equal(formatNotificationBody("Pain 0"), "Check-in");
  assert.equal(formatNotificationBody("Pain 0 · BP 122/78"), "Check-in · BP 122/78");
  assert.equal(formatNotificationBody("Check-in · BP 122/78"), "Check-in · BP 122/78");
  assert.equal(formatNotificationBody("Pain 10 · flare"), "Pain 10 · flare");
  assert.equal(formatNotificationBody("Pain 4"), "Pain 4");
});

test("toLocalDatetimeMinute and localDatetimeToUTCISO round to minute and convert local to UTC", () => {
  const prev = process.env.TZ;
  process.env.TZ = "America/Phoenix"; // UTC-7 year-round
  try {
    assert.equal(toLocalDatetimeMinute("2026-12-15T17:45:59Z"), "2026-12-15T10:45");
    assert.equal(toLocalDatetimeMinute("nope"), "");
    assert.equal(localDatetimeToUTCISO("2026-12-15T10:45"), "2026-12-15T17:45:00Z");
    assert.equal(localDatetimeToUTCISO("2026-12-15T10:45:58"), "2026-12-15T17:45:00Z");
    assert.equal(localDatetimeToUTCISO(""), null);
    assert.equal(localDatetimeToUTCISO("2026-02-30T10:00"), null);
    assert.equal(localDatetimeToUTCISO("not-a-date"), null);
  } finally {
    if (prev === undefined) delete process.env.TZ;
    else process.env.TZ = prev;
  }
});

test("canEditObservation allows only own observations with can_write", () => {
  const ownObs = { is_observation: true, author_id: "u-partner" };
  const otherObs = { is_observation: true, author_id: "u-other" };
  const selfLog = { is_observation: false, author_id: "u-partner" };
  assert.equal(canEditObservation(ownObs, "u-partner", { can_write: true }), true);
  assert.equal(canEditObservation(ownObs, "u-partner", { can_write: false }), false);
  assert.equal(canEditObservation(otherObs, "u-partner", { can_write: true }), false);
  assert.equal(canEditObservation(selfLog, "u-partner", { can_write: true }), false);
  assert.equal(canEditObservation(ownObs, null, { can_write: true }), false);
});

test("painWordLabel and painAriaLabel describe 0..10 in plain words matching severity bands", () => {
  assert.equal(painWordLabel(null), "");
  assert.equal(painWordLabel(11), "");
  assert.match(painWordLabel(0), /No pain/i);
  for (const n of [1, 2, 3]) {
    assert.match(painWordLabel(n), /^Mild\b/);
    assert.match(painAriaLabel(n), new RegExp(`^${n} — Mild`));
  }
  for (const n of [4, 5, 6]) {
    assert.match(painWordLabel(n), /^Moderate\b/);
    assert.match(painAriaLabel(n), new RegExp(`^${n} — Moderate`));
  }
  for (const n of [7, 8, 9, 10]) {
    assert.match(painWordLabel(n), /^Severe\b/);
    assert.match(painAriaLabel(n), new RegExp(`^${n} — Severe`));
  }
  assert.match(painAriaLabel(0), /^0 — No pain/i);
});

test("pickMostRecentEntry ignores observations and combines server logs with offline queue", () => {
  assert.equal(pickMostRecentEntry([], []), null);

  const serverLogs = [
    { id: 3, is_observation: true, pain_level: 8, short_notes: "partner note", tags: "left", created_at: "2026-12-15T12:00:00Z" },
    { id: 2, is_observation: false, pain_level: 0, short_notes: "bp check", tags: "bp-ok", created_at: "2026-12-15T10:00:00Z" },
    { id: 1, is_observation: false, pain_level: 5, short_notes: "older", tags: "lower-back", created_at: "2026-12-14T10:00:00Z" },
  ];
  const fromServer = pickMostRecentEntry(serverLogs, []);
  assert.deepEqual(fromServer, {
    pain_level: 0,
    short_notes: "bp check",
    tags: "bp-ok",
    created_at: "2026-12-15T10:00:00Z",
  });

  const pendingQueue = [
    {
      queued_at: "2026-12-15T13:00:00Z",
      payload: {
        pain_level: 6,
        short_notes: "queued flare",
        tags: "lower-back,left",
        created_at: "2026-12-15T13:00:00Z",
      },
    },
  ];
  const fromQueue = pickMostRecentEntry(serverLogs, pendingQueue);
  assert.equal(fromQueue.pain_level, 6);
  assert.equal(fromQueue.short_notes, "queued flare");
  assert.equal(fromQueue.tags, "lower-back,left");
});
