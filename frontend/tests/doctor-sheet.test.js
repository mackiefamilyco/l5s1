import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_DOCTOR_QUESTIONS,
  buildDoctorSheetModel,
  normalizeDoctorQuestions,
  pickTopTags,
  pickWorstDays,
  renderDoctorSheetHTML,
  sanitizeQuestionText,
} from "../js/doctor-sheet.js";

test("sanitizeQuestionText and normalizeDoctorQuestions clean whitespace and cap length/count", () => {
  assert.equal(sanitizeQuestionText("  Ask about\n\tPT  schedule  "), "Ask about PT schedule");
  const many = Array.from({ length: 25 }, (_, i) => `Question ${i + 1}`);
  const norm = normalizeDoctorQuestions(["", "  ", ...many]);
  assert.equal(norm.length, MAX_DOCTOR_QUESTIONS);
  assert.equal(norm[0], "Question 1");
});

test("pickWorstDays excludes zero-pain days and ranks by max_pain, avg_pain, then date", () => {
  const daily = [
    { date: "2026-12-01", count: 2, pain_count: 0, avg_pain: null, min_pain: null, max_pain: null },
    { date: "2026-12-02", count: 2, pain_count: 2, avg_pain: 6.0, min_pain: 4, max_pain: 8 },
    { date: "2026-12-03", count: 3, pain_count: 3, avg_pain: 7.5, min_pain: 6, max_pain: 8 },
    { date: "2026-12-04", count: 1, pain_count: 1, avg_pain: 9.0, min_pain: 9, max_pain: 9 },
  ];
  const worst = pickWorstDays(daily, 3);
  assert.deepEqual(
    worst.map((d) => d.date),
    ["2026-12-04", "2026-12-03", "2026-12-02"]
  );
});

test("pickTopTags sorts by count descending then key ascending", () => {
  const top = pickTopTags({ leg: 2, "lower-back": 5, left: 2, empty: 0 }, 3);
  assert.deepEqual(top, [
    { key: "lower-back", count: 5 },
    { key: "left", count: 2 },
    { key: "leg", count: 2 },
  ]);
});

test("buildDoctorSheetModel and renderDoctorSheetHTML include metrics, notes, and print-clean questions", () => {
  const summary = {
    patient_name: "Tom <M>",
    since: "2026-11-15T00:00:00Z",
    since_source: "last_visit",
    until: "2026-12-15T12:00:00Z",
    pack_filter_label: "Stenosis / spine",
    count: 12,
    pain_count: 10,
    avg_pain: 5.4,
    min_pain: 2,
    max_pain: 9,
    entries_per_week: 2.8,
    daily: [
      { date: "2026-12-10", count: 2, pain_count: 2, avg_pain: 8.5, min_pain: 8, max_pain: 9 },
    ],
    tag_counts: { "lower-back": 7, left: 4 },
    observations: [
      { created_at: "2026-12-11T15:00:00Z", author_name: "Jess", short_notes: "Limping after short walk" },
    ],
  };
  const model = buildDoctorSheetModel(
    summary,
    ["Should we review MRI?", "Safe stretching options?"],
    { labelForTag: (k) => (k === "lower-back" ? "Lower back" : k), locale: "en-US" }
  );
  assert.equal(model.patientName, "Tom <M>");
  assert.equal(model.avgPainText, "5.4 / 10");
  assert.equal(model.rangeText, "2 – 9");
  assert.equal(model.worstDays.length, 1);
  assert.equal(model.topTags[0].label, "Lower back");
  assert.equal(model.partnerNotes.length, 1);
  assert.equal(model.questions.length, 2);

  const html = renderDoctorSheetHTML(model, { readOnly: false, idPrefix: "clin" });
  assert.match(html, /Tom &lt;M&gt;/);
  assert.match(html, /5\.4 \/ 10/);
  assert.match(html, /2 – 9/);
  assert.match(html, /Lower back/);
  assert.match(html, /Limping after short walk/);
  assert.match(html, /ds-questions-editor no-print/);
  assert.match(html, /<ol class="ds-questions-print"><li>Should we review MRI\?<\/li><li>Safe stretching options\?<\/li><\/ol>/);
  // CSP safety: no inline styles or scripts
  assert.doesNotMatch(html, /\sstyle=/i);
  assert.doesNotMatch(html, /<script/i);
});
