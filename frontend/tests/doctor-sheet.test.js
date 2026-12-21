import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_DOCTOR_QUESTIONS,
  buildDoctorSheetModel,
  createDoctorQuestionsController,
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

test("doctor questions controller preserves typed text on add failure and clears only on retry success", async () => {
  let shouldFail = true;
  const ctrl = createDoctorQuestionsController({
    persist: async (list) => {
      if (shouldFail) throw new Error("Server temporarily unavailable");
      return { questions: list };
    },
  });
  ctrl.setQuestions(["Existing question"]);

  const ok1 = await ctrl.addQuestion("Ask about nerve block?");
  assert.equal(ok1, false);
  assert.equal(ctrl.state.newDraft, "Ask about nerve block?");
  assert.equal(ctrl.state.statusError, true);
  assert.equal(ctrl.state.statusText, "Server temporarily unavailable");
  assert.deepEqual(ctrl.state.questions, ["Existing question"]);

  const modelFail = buildDoctorSheetModel({ patient_name: "Tom" }, ctrl.state.questions);
  const htmlFail = renderDoctorSheetHTML(modelFail, {
    readOnly: false,
    newDraft: ctrl.state.newDraft,
    statusText: ctrl.state.statusText,
    statusError: ctrl.state.statusError,
    idPrefix: "clin",
  });
  assert.match(htmlFail, /value="Ask about nerve block\?"[^>]*data-ds-q-new/);
  assert.match(htmlFail, /class="status error"[^>]*data-ds-q-status>Server temporarily unavailable<\/p>/);

  // Retry succeeds using preserved draft text
  shouldFail = false;
  const ok2 = await ctrl.addQuestion();
  assert.equal(ok2, true);
  assert.equal(ctrl.state.newDraft, "");
  assert.equal(ctrl.state.statusError, false);
  assert.equal(ctrl.state.statusText, "Question added");
  assert.deepEqual(ctrl.state.questions, ["Existing question", "Ask about nerve block?"]);
});

test("doctor questions controller preserves typed edit draft on save failure and retries cleanly", async () => {
  let shouldFail = true;
  const ctrl = createDoctorQuestionsController({
    persist: async (list) => {
      if (shouldFail) throw new Error("Network offline");
      return { questions: list };
    },
  });
  ctrl.setQuestions(["Old question", "Second question"]);
  assert.equal(ctrl.startEdit(0), true);
  ctrl.setEditDraft("Updated question with details");

  const ok1 = await ctrl.saveEditedQuestion(0);
  assert.equal(ok1, false);
  assert.equal(ctrl.state.editingIndex, 0);
  assert.equal(ctrl.state.editDraft, "Updated question with details");
  assert.equal(ctrl.state.statusError, true);
  assert.equal(ctrl.state.statusText, "Network offline");
  assert.deepEqual(ctrl.state.questions, ["Old question", "Second question"]);

  const modelFail = buildDoctorSheetModel({ patient_name: "Tom" }, ctrl.state.questions);
  const htmlFail = renderDoctorSheetHTML(modelFail, {
    readOnly: false,
    editingIndex: ctrl.state.editingIndex,
    editDraft: ctrl.state.editDraft,
    statusText: ctrl.state.statusText,
    statusError: ctrl.state.statusError,
    idPrefix: "clin",
  });
  assert.match(htmlFail, /value="Updated question with details"[^>]*data-ds-q-edit-input="0"/);
  assert.match(htmlFail, /class="status error"[^>]*data-ds-q-status>Network offline<\/p>/);

  shouldFail = false;
  const ok2 = await ctrl.saveEditedQuestion(0);
  assert.equal(ok2, true);
  assert.equal(ctrl.state.editingIndex, -1);
  assert.equal(ctrl.state.editDraft, null);
  assert.equal(ctrl.state.statusError, false);
  assert.deepEqual(ctrl.state.questions, ["Updated question with details", "Second question"]);
});

test("read-only partner doctor sheet renders patient doctor_questions without edit controls", () => {
  const summary = {
    patient_name: "Alice",
    count: 2,
    pain_count: 2,
    avg_pain: 4.5,
    min_pain: 3,
    max_pain: 6,
    entries_per_week: 1.5,
    doctor_questions: ["Review MRI timing?", "Adjust PT stretches?"],
  };
  const model = buildDoctorSheetModel(summary);
  assert.deepEqual(model.questions, ["Review MRI timing?", "Adjust PT stretches?"]);

  const html = renderDoctorSheetHTML(model, { readOnly: true, idPrefix: "partner-sum" });
  assert.match(
    html,
    /<ol class="ds-questions-readonly no-print"><li>Review MRI timing\?<\/li><li>Adjust PT stretches\?<\/li><\/ol>/
  );
  assert.match(
    html,
    /<ol class="ds-questions-print"><li>Review MRI timing\?<\/li><li>Adjust PT stretches\?<\/li><\/ol>/
  );
  assert.doesNotMatch(html, /ds-questions-editor/);
  assert.doesNotMatch(html, /data-ds-q-new/);
  assert.doesNotMatch(html, /data-ds-q-edit/);
  assert.doesNotMatch(html, /data-ds-q-remove/);
  assert.doesNotMatch(html, /data-ds-q-add/);
  assert.doesNotMatch(html, /\sstyle=/i);

  const emptyModel = buildDoctorSheetModel({ patient_name: "Alice", doctor_questions: [] });
  const emptyHTML = renderDoctorSheetHTML(emptyModel, { readOnly: true, idPrefix: "partner-sum" });
  assert.match(emptyHTML, /No questions added yet\./);
  assert.match(emptyHTML, /ds-questions-blank-lines/);
  assert.doesNotMatch(emptyHTML, /data-ds-q-new/);
  assert.doesNotMatch(emptyHTML, /ds-charts/);
});

test("doctor sheet places compact sparkline + severity mix between ds-metrics and ds-two-col and shows avg delta when prior >= 3", () => {
  const summary = {
    patient_name: "Tom",
    count: 10,
    pain_count: 8,
    avg_pain: 5.1,
    min_pain: 2,
    max_pain: 9,
    entries_per_week: 3.2,
    daily: [
      { date: "2026-12-01", count: 2, pain_count: 2, avg_pain: 3.0, min_pain: 2, max_pain: 4 },
      { date: "2026-12-08", count: 3, pain_count: 3, avg_pain: 7.0, min_pain: 6, max_pain: 9 },
    ],
    pain_histogram: [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 0],
    observations: [{ created_at: "2026-12-05T12:00:00Z", author_name: "Sam", short_notes: "Rested" }],
    previous_period: { pain_count: 6, avg_pain: 6.3, min_pain: 4, max_pain: 8, severe_count: 2 },
  };
  const model = buildDoctorSheetModel(summary, [], { locale: "en-US" });
  assert.equal(model.avgPainDeltaText, "↓ 1.2 vs prior");

  const html = renderDoctorSheetHTML(model, { readOnly: true, idPrefix: "partner-sum" });
  const metricsPos = html.indexOf('class="ds-metrics"');
  const chartsPos = html.indexOf('class="ds-charts"');
  const twoColPos = html.indexOf('class="ds-two-col"');
  assert.ok(metricsPos > 0 && chartsPos > metricsPos && twoColPos > chartsPos, "ds-charts must sit between ds-metrics and ds-two-col");
  assert.ok(html.includes("↓ 1.2 vs prior"));
  assert.ok(html.includes("ds-sparkline-svg"));
  assert.ok(html.includes("ds-mix-svg"));
  assert.doesNotMatch(html, /\sstyle=/i);
});
