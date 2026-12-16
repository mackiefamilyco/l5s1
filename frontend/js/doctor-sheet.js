/**
 * Pure helpers and HTML renderer for the one-page Doctor sheet view.
 * Unit-tested in frontend/tests/doctor-sheet.test.js.
 */

import { formatCalendarDate } from "./helpers.js";
import { formatUTCShortDate } from "./summary-chart.js";

export const MAX_DOCTOR_QUESTIONS = 20;
export const MAX_DOCTOR_QUESTION_LEN = 300;
const MAX_WORST_DAYS = 5;
const MAX_TOP_TAGS = 10;
const MAX_PARTNER_NOTES = 5;

/** Clean a single question line: collapse whitespace/newlines and trim. */
export function sanitizeQuestionText(raw) {
  return String(raw ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Normalize an array of question strings (drop blanks, clamp length & count). */
export function normalizeDoctorQuestions(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list) {
    const q = sanitizeQuestionText(raw);
    if (!q) continue;
    out.push(q.slice(0, MAX_DOCTOR_QUESTION_LEN));
    if (out.length >= MAX_DOCTOR_QUESTIONS) break;
  }
  return out;
}

/**
 * Pick up to `limit` highest-pain days from summary.daily (excluding days with
 * no pain readings), ordered by max_pain desc, avg_pain desc, date desc.
 */
export function pickWorstDays(daily, limit = MAX_WORST_DAYS) {
  if (!Array.isArray(daily) || !daily.length) return [];
  return daily
    .filter((d) => d && Number(d.pain_count) > 0 && d.max_pain != null)
    .map((d) => ({
      date: String(d.date || ""),
      max_pain: Number(d.max_pain),
      avg_pain: Number(d.avg_pain ?? d.max_pain),
      min_pain: Number(d.min_pain ?? d.max_pain),
      count: Number(d.count || d.pain_count || 0),
      pain_count: Number(d.pain_count || 0),
    }))
    .sort(
      (a, b) =>
        b.max_pain - a.max_pain ||
        b.avg_pain - a.avg_pain ||
        b.date.localeCompare(a.date)
    )
    .slice(0, limit);
}

/**
 * Pick top `limit` tags by count desc, then key asc.
 */
export function pickTopTags(tagCounts, limit = MAX_TOP_TAGS) {
  if (!tagCounts || typeof tagCounts !== "object") return [];
  return Object.entries(tagCounts)
    .filter(([, count]) => Number(count) > 0)
    .map(([key, count]) => ({ key, count: Number(count) }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
    .slice(0, limit);
}

/**
 * Build a compact one-page Doctor sheet view model from `/api/logs/summary`
 * and the user's saved questions list.
 */
export function buildDoctorSheetModel(summary, questions = [], opts = {}) {
  const labelForTag = opts.labelForTag || ((k) => k);
  const locale = opts.locale;
  const formatLocalDate = (iso) => {
    if (!iso) return "—";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString(locale);
  };

  const data = summary || {};
  const sinceText = data.since
    ? data.since_source === "last_visit"
      ? formatCalendarDate(data.since, locale)
      : formatLocalDate(data.since)
    : "—";
  const untilText = data.until ? formatLocalDate(data.until) : formatLocalDate(new Date().toISOString());

  const painCount = Number(data.pain_count ?? 0);
  const entryCount = Number(data.count ?? 0);
  const worstDays = pickWorstDays(data.daily, MAX_WORST_DAYS).map((d) => ({
    ...d,
    dateLabel: formatUTCShortDate(d.date, locale) || d.date,
  }));
  const topTags = pickTopTags(data.tag_counts, MAX_TOP_TAGS).map((t) => ({
    ...t,
    label: labelForTag(t.key),
  }));

  const allObs = Array.isArray(data.observations) ? data.observations : [];
  const partnerNotes = allObs.slice(0, MAX_PARTNER_NOTES).map((o) => ({
    dateLabel: formatLocalDate(o.created_at),
    author: String(o.author_name || "Partner"),
    notes: String(o.short_notes || "").trim(),
  }));

  return {
    patientName: String(data.patient_name || "Patient"),
    dateRange: `${sinceText} – ${untilText}`,
    focusLabel: data.pack_filter_label ? String(data.pack_filter_label) : "All conditions",
    entryCount,
    painCount,
    avgPainText: painCount > 0 ? `${Number(data.avg_pain || 0).toFixed(1)} / 10` : "No pain readings",
    rangeText: painCount > 0 ? `${data.min_pain} – ${data.max_pain}` : "—",
    entriesPerWeekText: Number(data.entries_per_week || 0).toFixed(1),
    worstDays,
    topTags,
    partnerNotes,
    partnerNotesExtra: Math.max(0, allObs.length - partnerNotes.length),
    questions: normalizeDoctorQuestions(questions),
  };
}

/**
 * Render the Doctor sheet HTML. All edit controls carry `.no-print` so the
 * printed sheet contains only clean summary metrics, notes, and questions.
 */
export function renderDoctorSheetHTML(model, opts = {}) {
  const readOnly = Boolean(opts.readOnly);
  const editingIndex = Number.isInteger(opts.editingIndex) ? opts.editingIndex : -1;
  const statusText = String(opts.statusText || "");
  const statusError = Boolean(opts.statusError);
  const idPrefix = escapeAttr(opts.idPrefix || "clin");

  const worstDaysHTML = model.worstDays.length
    ? `<ul class="ds-list">${model.worstDays
        .map(
          (d) =>
            `<li class="ds-list-row"><span class="ds-day-date">${escapeHtml(d.dateLabel)}</span><span class="ds-day-val">Peak <strong>${d.max_pain}</strong> · avg ${d.avg_pain.toFixed(1)} (${d.pain_count} ${d.pain_count === 1 ? "entry" : "entries"})</span></li>`
        )
        .join("")}</ul>`
    : `<p class="muted ds-empty">No pain readings in this period.</p>`;

  const topTagsHTML = model.topTags.length
    ? `<ul class="ds-tag-list">${model.topTags
        .map(
          (t) =>
            `<li class="ds-tag-pill"><span>${escapeHtml(t.label)}</span><span class="ds-tag-count">${t.count}</span></li>`
        )
        .join("")}</ul>`
    : `<p class="muted ds-empty">No tags in this period.</p>`;

  const partnerNotesHTML = model.partnerNotes.length
    ? `<section class="ds-section">
        <h4 class="ds-heading">Care partner notes</h4>
        <ul class="ds-notes-list">${model.partnerNotes
          .map(
            (n) =>
              `<li class="ds-note-item"><span class="ds-note-meta">${escapeHtml(n.dateLabel)} · ${escapeHtml(n.author)}</span><span class="ds-note-text">${escapeHtml(n.notes || "(No note text)")}</span></li>`
          )
          .join("")}</ul>
        ${
          model.partnerNotesExtra > 0
            ? `<p class="muted ds-more-note">+ ${model.partnerNotesExtra} more partner ${model.partnerNotesExtra === 1 ? "note" : "notes"} in full summary.</p>`
            : ""
        }
      </section>`
    : "";

  const questionsPrintHTML = model.questions.length
    ? `<ol class="ds-questions-print">${model.questions
        .map((q) => `<li>${escapeHtml(q)}</li>`)
        .join("")}</ol>`
    : `<div class="ds-questions-blank-lines" aria-hidden="true"><span></span><span></span><span></span></div>`;

  let questionsEditorHTML = "";
  if (!readOnly) {
    const itemsHTML = model.questions.length
      ? `<ul class="ds-questions-edit-list">${model.questions
          .map((q, idx) => {
            if (idx === editingIndex) {
              const editInputId = `${idPrefix}-ds-q-edit-${idx}`;
              return `<li class="ds-q-row ds-q-row--editing" data-q-index="${idx}">
                <label class="sr-only" for="${editInputId}">Edit question ${idx + 1}</label>
                <input id="${editInputId}" type="text" class="ds-q-edit-input" maxlength="${MAX_DOCTOR_QUESTION_LEN}" value="${escapeAttr(q)}" data-ds-q-edit-input="${idx}" />
                <div class="ds-q-actions">
                  <button type="button" class="primary ds-q-btn" data-ds-q-save="${idx}">Save</button>
                  <button type="button" class="ghost ds-q-btn" data-ds-q-cancel="${idx}">Cancel</button>
                </div>
              </li>`;
            }
            return `<li class="ds-q-row" data-q-index="${idx}">
              <span class="ds-q-text">${escapeHtml(q)}</span>
              <div class="ds-q-actions">
                <button type="button" class="ghost ds-q-btn" data-ds-q-edit="${idx}" aria-label="Edit question ${idx + 1}">Edit</button>
                <button type="button" class="ghost ds-q-btn ds-q-btn--danger" data-ds-q-remove="${idx}" aria-label="Remove question ${idx + 1}">Remove</button>
              </div>
            </li>`;
          })
          .join("")}</ul>`
      : `<p class="muted ds-empty">No questions added yet. Add a few lines you want to cover at your appointment.</p>`;

    const addInputId = `${idPrefix}-ds-q-new`;
    questionsEditorHTML = `
      <div class="ds-questions-editor no-print">
        ${itemsHTML}
        <div class="ds-q-add-row">
          <label class="ds-q-add-label" for="${addInputId}">
            <span>Add a question</span>
            <input id="${addInputId}" type="text" class="ds-q-input" maxlength="${MAX_DOCTOR_QUESTION_LEN}" placeholder="e.g. Should I adjust physical therapy?" data-ds-q-new />
          </label>
          <button type="button" class="secondary ds-q-add-btn" data-ds-q-add>Add</button>
        </div>
        <p class="status${statusError ? " error" : ""}" role="status" aria-live="polite" data-ds-q-status>${escapeHtml(statusText)}</p>
      </div>`;
  } else if (model.questions.length) {
    questionsEditorHTML = `<ol class="ds-questions-readonly no-print">${model.questions
      .map((q) => `<li>${escapeHtml(q)}</li>`)
      .join("")}</ol>`;
  }

  return `
    <article class="doctor-sheet" aria-label="One-page doctor sheet">
      <header class="ds-header">
        <div class="ds-header-main">
          <h3 class="ds-title">${escapeHtml(model.patientName)}</h3>
          <p class="ds-subtitle">${escapeHtml(model.dateRange)} · ${escapeHtml(model.focusLabel)}</p>
        </div>
        <div class="ds-header-meta">L5S1 Doctor sheet</div>
      </header>

      <div class="ds-metrics" role="region" aria-label="Pain overview">
        <div class="ds-metric">
          <span class="ds-metric-label">Average pain</span>
          <strong class="ds-metric-value">${escapeHtml(model.avgPainText)}</strong>
        </div>
        <div class="ds-metric">
          <span class="ds-metric-label">Pain range</span>
          <strong class="ds-metric-value">${escapeHtml(model.rangeText)}</strong>
        </div>
        <div class="ds-metric">
          <span class="ds-metric-label">Check-ins</span>
          <strong class="ds-metric-value">${model.entryCount} (${escapeHtml(model.entriesPerWeekText)}/wk)</strong>
        </div>
      </div>

      <div class="ds-two-col">
        <section class="ds-section">
          <h4 class="ds-heading">Worst days</h4>
          ${worstDaysHTML}
        </section>
        <section class="ds-section">
          <h4 class="ds-heading">Top tags</h4>
          ${topTagsHTML}
        </section>
      </div>

      ${partnerNotesHTML}

      <section class="ds-section ds-questions-section">
        <h4 class="ds-heading">Questions to ask</h4>
        ${questionsEditorHTML}
        <div class="print-only">${questionsPrintHTML}</div>
      </section>
    </article>
  `;
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

function escapeAttr(s) {
  return escapeHtml(s).replace(/`/g, "");
}
