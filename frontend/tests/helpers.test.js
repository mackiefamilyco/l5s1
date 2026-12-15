import test from "node:test";
import assert from "node:assert/strict";
import {
  autoOpenPatientId,
  calendarDateInput,
  canEditObservation,
  canWriteObservation,
  catalogSignature,
  formatCalendarDate,
  formatNotificationBody,
  isValidPainSelection,
  localDatetimeToUTCISO,
  painBand,
  painLabel,
  painReadoutText,
  parseModeFromUrl,
  parseModeParam,
  runExclusive,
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
