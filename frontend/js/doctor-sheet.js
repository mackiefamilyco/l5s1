/**
 * Pure helpers and HTML renderer for the one-page Doctor sheet view.
 * Unit-tested in frontend/tests/doctor-sheet.test.js.
 */

import { formatCalendarDate } from "./helpers.js";
import { formatUTCShortDate } from "./summary-chart.js";
import { formatDoctorAvgDelta, renderDoctorSparklineAndMix } from "./summary-graphs.js";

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
 * DOM-free state controller for the Doctor sheet "Questions to ask" editor.
 * Preserves unsaved add/edit draft text when persistence fails so the user can
 * retry without retyping, and records the error message for display.
 *
 * @param {{ persist: (questions: string[]) => Promise<string[] | { questions?: string[] }>, onChange?: () => void }} opts
 */
export function createDoctorQuestionsController({ persist, onChange = () => {} }) {
  const state = {
    questions: [],
    loaded: false,
    editingIndex: -1,
    newDraft: "",
    editDraft: null,
    saving: false,
    statusText: "",
    statusError: false,
  };

  function setQuestions(list, { loaded = true } = {}) {
    state.questions = normalizeDoctorQuestions(list || []);
    if (loaded) state.loaded = true;
    if (state.editingIndex >= state.questions.length) {
      state.editingIndex = -1;
      state.editDraft = null;
    }
  }

  function setNewDraft(raw) {
    state.newDraft = String(raw ?? "");
  }

  function setEditDraft(raw) {
    state.editDraft = String(raw ?? "");
  }

  function startEdit(idx) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= state.questions.length) return false;
    state.editingIndex = idx;
    state.editDraft = state.questions[idx];
    state.statusText = "";
    state.statusError = false;
    onChange();
    return true;
  }

  function cancelEdit() {
    state.editingIndex = -1;
    state.editDraft = null;
    onChange();
  }

  function reset() {
    state.questions = [];
    state.loaded = false;
    state.editingIndex = -1;
    state.newDraft = "";
    state.editDraft = null;
    state.saving = false;
    state.statusText = "";
    state.statusError = false;
  }

  async function saveList(nextList, successMsg, { clearNewDraft = false, clearEdit = false } = {}) {
    if (state.saving) return false;
    const cleaned = normalizeDoctorQuestions(nextList);
    state.saving = true;
    state.statusText = "Saving…";
    state.statusError = false;
    onChange();
    try {
      const res = await persist(cleaned);
      const savedList = Array.isArray(res) ? res : res?.questions;
      state.questions = normalizeDoctorQuestions(savedList ?? cleaned);
      if (clearNewDraft) {
        state.newDraft = "";
      }
      if (clearEdit || state.editingIndex >= state.questions.length) {
        state.editingIndex = -1;
        state.editDraft = null;
      }
      state.statusText = successMsg;
      state.statusError = false;
      return true;
    } catch (err) {
      const msg =
        err && typeof err.message === "string" && err.message.trim()
          ? err.message.trim()
          : "Could not save questions";
      state.statusText = msg;
      state.statusError = true;
      return false;
    } finally {
      state.saving = false;
      onChange();
    }
  }

  async function addQuestion(rawText) {
    const raw = rawText !== undefined ? String(rawText ?? "") : state.newDraft;
    state.newDraft = raw;
    const text = sanitizeQuestionText(raw);
    if (!text) {
      state.statusText = "Type a question first.";
      state.statusError = true;
      onChange();
      return false;
    }
    if (state.questions.length >= MAX_DOCTOR_QUESTIONS) {
      state.statusText = `You can save up to ${MAX_DOCTOR_QUESTIONS} questions.`;
      state.statusError = true;
      onChange();
      return false;
    }
    return saveList([...state.questions, text], "Question added", { clearNewDraft: true });
  }

  async function saveEditedQuestion(idx, rawText) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= state.questions.length) return false;
    const raw =
      rawText !== undefined
        ? String(rawText ?? "")
        : state.editDraft != null
          ? state.editDraft
          : state.questions[idx];
    state.editingIndex = idx;
    state.editDraft = raw;
    const text = sanitizeQuestionText(raw);
    if (!text) {
      return removeQuestion(idx, { fromEdit: true });
    }
    const next = [...state.questions];
    next[idx] = text;
    return saveList(next, "Question updated", { clearEdit: true });
  }

  async function removeQuestion(idx, { fromEdit = false } = {}) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= state.questions.length) return false;
    const next = state.questions.filter((_, i) => i !== idx);
    const clearEdit = fromEdit || state.editingIndex === idx || state.editingIndex > idx;
    return saveList(next, "Question removed", { clearEdit });
  }

  return {
    state,
    setQuestions,
    setNewDraft,
    setEditDraft,
    startEdit,
    cancelEdit,
    reset,
    addQuestion,
    saveEditedQuestion,
    removeQuestion,
  };
}

/**
 * Build a compact one-page Doctor sheet view model from `/api/logs/summary`
 * and the user's saved questions list.
 */
export function buildDoctorSheetModel(summary, questions, opts = {}) {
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

  const rawQuestions = questions !== undefined ? questions : data.doctor_questions;

  return {
    patientName: String(data.patient_name || "Patient"),
    dateRange: `${sinceText} – ${untilText}`,
    focusLabel: data.pack_filter_label ? String(data.pack_filter_label) : "All conditions",
    entryCount,
    painCount,
    avgPainText: painCount > 0 ? `${Number(data.avg_pain || 0).toFixed(1)} / 10` : "No pain readings",
    avgPainDeltaText: formatDoctorAvgDelta(data),
    rangeText: painCount > 0 ? `${data.min_pain} – ${data.max_pain}` : "—",
    entriesPerWeekText: Number(data.entries_per_week || 0).toFixed(1),
    worstDays,
    topTags,
    partnerNotes,
    partnerNotesExtra: Math.max(0, allObs.length - partnerNotes.length),
    questions: normalizeDoctorQuestions(rawQuestions),
    locale,
    chartsData: {
      pain_count: painCount,
      daily: Array.isArray(data.daily) ? data.daily : [],
      pain_histogram: Array.isArray(data.pain_histogram) ? data.pain_histogram : [],
      observations: allObs,
    },
  };
}

/**
 * Render the Doctor sheet HTML. All edit controls carry `.no-print` so the
 * printed sheet contains only clean summary metrics, notes, and questions.
 */
export function renderDoctorSheetHTML(model, opts = {}) {
  const readOnly = Boolean(opts.readOnly);
  const editingIndex = Number.isInteger(opts.editingIndex) ? opts.editingIndex : -1;
  const newDraft = opts.newDraft != null ? String(opts.newDraft) : "";
  const editDraft = opts.editDraft != null ? String(opts.editDraft) : null;
  const saving = Boolean(opts.saving);
  const statusText = String(opts.statusText || "");
  const statusError = Boolean(opts.statusError);
  const idPrefix = escapeAttr(opts.idPrefix || "clin");
  const disabledAttr = saving ? " disabled" : "";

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
              const editVal = editDraft != null ? editDraft : q;
              return `<li class="ds-q-row ds-q-row--editing" data-q-index="${idx}">
                <label class="sr-only" for="${editInputId}">Edit question ${idx + 1}</label>
                <input id="${editInputId}" type="text" class="ds-q-edit-input" maxlength="${MAX_DOCTOR_QUESTION_LEN}" value="${escapeAttr(editVal)}" data-ds-q-edit-input="${idx}" />
                <div class="ds-q-actions">
                  <button type="button" class="primary ds-q-btn" data-ds-q-save="${idx}"${disabledAttr}>Save</button>
                  <button type="button" class="ghost ds-q-btn" data-ds-q-cancel="${idx}"${disabledAttr}>Cancel</button>
                </div>
              </li>`;
            }
            return `<li class="ds-q-row" data-q-index="${idx}">
              <span class="ds-q-text">${escapeHtml(q)}</span>
              <div class="ds-q-actions">
                <button type="button" class="ghost ds-q-btn" data-ds-q-edit="${idx}" aria-label="Edit question ${idx + 1}"${disabledAttr}>Edit</button>
                <button type="button" class="ghost ds-q-btn ds-q-btn--danger" data-ds-q-remove="${idx}" aria-label="Remove question ${idx + 1}"${disabledAttr}>Remove</button>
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
            <input id="${addInputId}" type="text" class="ds-q-input" maxlength="${MAX_DOCTOR_QUESTION_LEN}" placeholder="e.g. Should I adjust physical therapy?" value="${escapeAttr(newDraft)}" data-ds-q-new />
          </label>
          <button type="button" class="secondary ds-q-add-btn" data-ds-q-add${disabledAttr}>Add</button>
        </div>
        <p class="status${statusError ? " error" : ""}" role="status" aria-live="polite" data-ds-q-status>${escapeHtml(statusText)}</p>
      </div>`;
  } else if (model.questions.length) {
    questionsEditorHTML = `<ol class="ds-questions-readonly no-print">${model.questions
      .map((q) => `<li>${escapeHtml(q)}</li>`)
      .join("")}</ol>`;
  } else {
    questionsEditorHTML = `<p class="muted ds-empty no-print">No questions added yet.</p>`;
  }

  const chartsHTML = model.chartsData
    ? renderDoctorSparklineAndMix(model.chartsData, {
        idPrefix: opts.idPrefix || "clin",
        locale: model.locale,
      })
    : "";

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
          ${model.avgPainDeltaText ? `<span class="ds-metric-delta">${escapeHtml(model.avgPainDeltaText)}</span>` : ""}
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

      ${chartsHTML}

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
