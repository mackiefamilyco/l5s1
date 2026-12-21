import { bindTablistKeyboard } from "./a11y.js";
import { api } from "./api.js";
import { appShareText } from "./dialog.js";
import {
  buildDoctorSheetModel,
  createDoctorQuestionsController,
  renderDoctorSheetHTML,
} from "./doctor-sheet.js";
import {
  buildShareSummaryText,
  calendarDateInput,
  formatCalendarDate,
  localDateInput,
  painBand,
  toLocalDatetimeMinute,
} from "./helpers.js";
import {
  renderPainTrendChart,
  resolveLastVisitState,
  sliceTimeline,
} from "./summary-chart.js";
import {
  renderDailyCalendarGrid,
  renderPeriodComparisonChart,
  renderTagPainLollipopChart,
  renderTimingPatternsChart,
  renderWeeklyTagFrequencyChart,
} from "./summary-graphs.js";
import {
  ensureTagCatalog,
  formatWhen,
  labelForTag,
  painBadge,
  renderTagBadges,
  renderTagCountBadges,
} from "./tags.js";

let ownSummaryView = null;

export function initClinician() {
  const root = document.getElementById("clin-summary-root");
  if (!root) return;
  ownSummaryView = createSummaryView({
    container: root,
    idPrefix: "clin",
    readOnly: false,
  });
  ownSummaryView.load();
}

/** Reload when user opens Summary tab. */
export function loadClinicianSummary() {
  if (!ownSummaryView) {
    initClinician();
    return;
  }
  return ownSummaryView.load();
}

/** Reset cached summary/questions state when signing out. */
export function resetClinicianState() {
  ownSummaryView?.reset?.();
}

/**
 * Reusable Visit Summary renderer for both the user's own Summary tab
 * (readOnly: false) and a care partner's read-only view of a linked patient
 * (readOnly: true, fetching GET /api/logs/summary?patient_id=<id>).
 *
 * @param {{ container: HTMLElement, idPrefix: string, readOnly?: boolean, onPrint?: () => void }} opts
 */
export function createSummaryView({ container, idPrefix, readOnly = false, onPrint = null }) {
  let activePreset = "90";
  let activePackFilter = "all";
  let activePatientId = null;
  let activeSubView = "summary"; // "summary" | "doctor"
  let activeTrendTab = "trend"; // "trend" | "calendar"
  let lastSummary = null;
  let showAllTimeline = false;
  let effectiveLastVisitISO = null;
  let loadSeq = 0;
  const questionsCtrl = createDoctorQuestionsController({
    persist: (cleaned) =>
      api("/api/auth/doctor-questions", {
        method: "PUT",
        body: { questions: cleaned },
      }),
    onChange: () => renderDoctorSheet(),
  });

  container.innerHTML = buildSummaryShellHTML(idPrefix, readOnly);

  const q = (sel) => container.querySelector(`[data-sum="${sel}"]`);
  const viewTabsEl = q("view-tabs");
  const periodEl = q("period-label");
  const printMetaEl = q("print-meta");
  const presetsEl = q("presets");
  const lastVisitPresetBtn = q("preset-last-visit");
  const datesToggleBtn = q("dates-toggle");
  const datesPanelEl = q("dates-panel");
  const lastVisitLabelEl = q("last-visit-label");
  const lastVisitNoteEl = q("last-visit-note");
  const lastVisitInput = q("last-visit-input");
  const visitTodayBtn = q("btn-visit-today");
  const visitSaveBtn = q("btn-visit-save");
  const visitClearBtn = q("btn-visit-clear");
  const visitStatusEl = q("visit-status");
  const sinceInput = q("since-input");
  const customRefreshBtn = q("btn-custom-refresh");
  const packFiltersEl = q("pack-filters");
  const errorEl = q("error");
  const bodyEl = q("body");
  const doctorSheetEl = q("doctor-sheet");
  const printBtnEl = q("btn-print");
  const overviewEl = q("overview");
  const periodCompareEl = q("period-compare");
  const trendChartSec = q("trend-chart-section");
  const trendHeadingEl = q("trend-heading");
  const trendViewTabsEl = q("trend-view-tabs");
  const trendChartEl = q("trend-chart");
  const calendarChartEl = q("calendar-chart");
  const histEl = q("histogram");
  const timingSecEl = q("timing-section");
  const timingEl = q("timing-patterns");
  const tagsHeadingEl = q("tags-heading");
  const tagsEl = q("tags");
  const tagPainEl = q("tag-pain");
  const tagFreqEl = q("tag-freq");
  const obsListEl = q("observations");
  const trendListEl = q("trend-list");
  const timelineFooterEl = q("timeline-footer");

  function setTrendTab(nextTab) {
    activeTrendTab = nextTab === "calendar" ? "calendar" : "trend";
    const hasTrend = Boolean(trendChartEl?.innerHTML);
    const hasCal = Boolean(calendarChartEl?.innerHTML);
    const effTab = activeTrendTab === "trend" && !hasTrend && hasCal ? "calendar" : activeTrendTab;
    trendViewTabsEl?.querySelectorAll('button[role="tab"]').forEach((tab) => {
      const on = tab.dataset.trendView === effTab;
      tab.classList.toggle("active", on);
      tab.setAttribute("aria-selected", on ? "true" : "false");
      tab.setAttribute("tabindex", on ? "0" : "-1");
    });
    if (trendChartEl) trendChartEl.hidden = effTab !== "trend" || !hasTrend;
    if (calendarChartEl) calendarChartEl.hidden = effTab !== "calendar" || !hasCal;
  }

  trendViewTabsEl?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-trend-view]");
    if (!btn) return;
    setTrendTab(btn.dataset.trendView);
  });
  bindTablistKeyboard(trendViewTabsEl, (tab) => setTrendTab(tab.dataset.trendView));

  function setSubView(nextView) {
    activeSubView = nextView === "doctor" ? "doctor" : "summary";
    const isDoc = activeSubView === "doctor";
    container.classList.toggle("is-doctor-sheet", isDoc);
    container.closest(".clin-card")?.classList.toggle("is-doctor-sheet", isDoc);
    viewTabsEl?.querySelectorAll('button[role="tab"]').forEach((tab) => {
      const on = tab.dataset.sumView === activeSubView;
      tab.classList.toggle("active", on);
      tab.setAttribute("aria-selected", on ? "true" : "false");
      tab.setAttribute("tabindex", on ? "0" : "-1");
    });
    if (bodyEl) bodyEl.hidden = isDoc || !lastSummary;
    if (doctorSheetEl) doctorSheetEl.hidden = !isDoc || !lastSummary;
    if (printBtnEl) {
      printBtnEl.textContent = isDoc ? "Print doctor sheet" : "Print";
    }
    if (isDoc && lastSummary) {
      renderDoctorSheet();
    }
  }

  viewTabsEl?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-sum-view]");
    if (!btn) return;
    setSubView(btn.dataset.sumView);
  });
  bindTablistKeyboard(viewTabsEl, (tab) => setSubView(tab.dataset.sumView));

  // Wire Dates disclosure
  datesToggleBtn?.addEventListener("click", () => {
    const open = datesToggleBtn.getAttribute("aria-expanded") !== "true";
    datesToggleBtn.setAttribute("aria-expanded", open ? "true" : "false");
    if (datesPanelEl) datesPanelEl.hidden = !open;
  });

  // Wire preset buttons
  presetsEl?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-days], button[data-preset]");
    if (!btn || btn.disabled) return;
    showAllTimeline = false;
    if (btn.dataset.preset === "last_visit") {
      activePreset = "last_visit";
      if (sinceInput) sinceInput.value = "";
      syncPresetUI();
      void refresh();
      return;
    }
    activePreset = btn.dataset.days;
    const days = Number(btn.dataset.days);
    if (sinceInput) {
      const d = new Date();
      d.setDate(d.getDate() - days);
      sinceInput.value = toLocalDatetimeMinute(d);
    }
    syncPresetUI();
    void refresh();
  });

  // Wire custom range button
  customRefreshBtn?.addEventListener("click", () => {
    activePreset = "custom";
    showAllTimeline = false;
    syncPresetUI();
    void refresh();
  });

  // Wire Print / Share
  q("btn-print")?.addEventListener("click", () => {
    const isDoc = activeSubView === "doctor";
    if (isDoc) {
      document.body.classList.add("print-doctor-sheet");
      window.addEventListener(
        "afterprint",
        () => document.body.classList.remove("print-doctor-sheet"),
        { once: true }
      );
    }
    if (typeof onPrint === "function") onPrint();
    else window.print();
  });
  q("btn-share")?.addEventListener("click", () => {
    void shareSummary();
  });

  // Wire Doctor sheet editable questions (own summary only)
  if (!readOnly && doctorSheetEl) {
    doctorSheetEl.addEventListener("input", (e) => {
      if (e.target.matches("[data-ds-q-new]")) {
        questionsCtrl.setNewDraft(e.target.value);
      } else if (e.target.matches("[data-ds-q-edit-input]")) {
        questionsCtrl.setEditDraft(e.target.value);
      }
    });
    doctorSheetEl.addEventListener("click", (e) => {
      if (e.target.closest("[data-ds-q-add]")) {
        void addDoctorQuestion();
        return;
      }
      const editBtn = e.target.closest("[data-ds-q-edit]");
      if (editBtn) {
        const idx = Number(editBtn.dataset.dsQEdit);
        if (questionsCtrl.startEdit(idx)) {
          doctorSheetEl.querySelector(`[data-ds-q-edit-input="${idx}"]`)?.focus();
        }
        return;
      }
      const saveBtn = e.target.closest("[data-ds-q-save]");
      if (saveBtn) {
        void saveEditedDoctorQuestion(Number(saveBtn.dataset.dsQSave));
        return;
      }
      if (e.target.closest("[data-ds-q-cancel]")) {
        questionsCtrl.cancelEdit();
        return;
      }
      const remBtn = e.target.closest("[data-ds-q-remove]");
      if (remBtn) {
        void removeDoctorQuestion(Number(remBtn.dataset.dsQRemove));
      }
    });
    doctorSheetEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.matches("[data-ds-q-new]")) {
        e.preventDefault();
        void addDoctorQuestion();
      } else if (e.key === "Enter" && e.target.matches("[data-ds-q-edit-input]")) {
        e.preventDefault();
        void saveEditedDoctorQuestion(Number(e.target.dataset.dsQEditInput));
      } else if (e.key === "Escape" && e.target.matches("[data-ds-q-edit-input]")) {
        e.preventDefault();
        questionsCtrl.cancelEdit();
      }
    });
  }

  function renderDoctorSheet() {
    if (!doctorSheetEl || !lastSummary) return;
    const qs = questionsCtrl.state;
    const model = buildDoctorSheetModel(lastSummary, qs.questions, { labelForTag });
    doctorSheetEl.innerHTML = renderDoctorSheetHTML(model, {
      readOnly,
      editingIndex: qs.editingIndex,
      newDraft: qs.newDraft,
      editDraft: qs.editDraft,
      saving: qs.saving,
      statusText: qs.statusText,
      statusError: qs.statusError,
      idPrefix,
    });
  }

  async function loadDoctorQuestions() {
    if (readOnly) {
      questionsCtrl.setQuestions(lastSummary?.doctor_questions || [], { loaded: true });
      return;
    }
    try {
      const data = await api("/api/auth/doctor-questions");
      questionsCtrl.setQuestions(data?.questions || [], { loaded: true });
    } catch {
      /* keep existing local copy if fetch fails */
    }
  }

  async function addDoctorQuestion() {
    const input = doctorSheetEl?.querySelector("[data-ds-q-new]");
    await questionsCtrl.addQuestion(input?.value);
    doctorSheetEl?.querySelector("[data-ds-q-new]")?.focus();
  }

  async function saveEditedDoctorQuestion(idx) {
    const input = doctorSheetEl?.querySelector(`[data-ds-q-edit-input="${idx}"]`);
    const saved = await questionsCtrl.saveEditedQuestion(idx, input?.value);
    if (!saved) {
      doctorSheetEl?.querySelector(`[data-ds-q-edit-input="${idx}"]`)?.focus();
    }
  }

  async function removeDoctorQuestion(idx) {
    await questionsCtrl.removeQuestion(idx);
  }

  // Wire condition focus chips
  packFiltersEl?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-pack-filter]");
    if (!btn) return;
    activePackFilter = btn.dataset.packFilter || "all";
    showAllTimeline = false;
    syncPackFilterUI();
    void refresh();
  });

  // Wire data table toggles and expandable graph disclosures across Visit summary & Doctor sheet
  container.addEventListener("click", (e) => {
    const tblBtn = e.target.closest(".chart-table-toggle");
    if (tblBtn) {
      const open = tblBtn.getAttribute("aria-expanded") !== "true";
      tblBtn.setAttribute("aria-expanded", open ? "true" : "false");
      const hideLabel = tblBtn.dataset.tableHide || "Hide daily data table";
      const showLabel = tblBtn.dataset.tableShow || "Show daily data table";
      tblBtn.textContent = open ? hideLabel : showLabel;
      const targetId = tblBtn.getAttribute("aria-controls");
      const target = targetId ? document.getElementById(targetId) : null;
      if (target) target.hidden = !open;
      return;
    }
    const freqBtn = e.target.closest("[data-freq-toggle]");
    if (freqBtn) {
      const open = freqBtn.getAttribute("aria-expanded") !== "true";
      freqBtn.setAttribute("aria-expanded", open ? "true" : "false");
      const targetId = freqBtn.getAttribute("aria-controls");
      const target = targetId ? document.getElementById(targetId) : null;
      if (target) target.hidden = !open;
    }
  });

  // Wire timeline "Show all" / "Show fewer" toggle
  timelineFooterEl?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-timeline-toggle]");
    if (!btn || !lastSummary) return;
    showAllTimeline = !showAllTimeline;
    renderTimeline(lastSummary);
  });

  // Wire Last Visit editor (only present when !readOnly)
  if (!readOnly) {
    visitTodayBtn?.addEventListener("click", () => {
      if (lastVisitInput) lastVisitInput.value = localDateInput();
    });
    visitSaveBtn?.addEventListener("click", () => {
      void saveLastVisit();
    });
    visitClearBtn?.addEventListener("click", () => {
      void clearLastVisit();
    });
  }

  function syncPresetUI(presetTitle) {
    presetsEl?.querySelectorAll("button").forEach((b) => {
      const id = b.dataset.preset || b.dataset.days;
      const on = id === activePreset;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
    if (lastVisitPresetBtn) {
      lastVisitPresetBtn.disabled = !effectiveLastVisitISO;
      if (presetTitle) {
        lastVisitPresetBtn.title = presetTitle;
      } else {
        lastVisitPresetBtn.title = effectiveLastVisitISO
          ? `Since ${effectiveLastVisitISO}`
          : "No last visit date saved";
      }
    }
  }

  function syncPackFilterUI() {
    packFiltersEl?.querySelectorAll("button[data-pack-filter]").forEach((b) => {
      const on = (b.dataset.packFilter || "all") === activePackFilter;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function renderPackFilters(filters) {
    if (!packFiltersEl) return;
    const list =
      Array.isArray(filters) && filters.length
        ? filters
        : [{ key: "all", label: "All conditions" }];
    if (!list.some((f) => f.key === activePackFilter)) {
      activePackFilter = "all";
    }
    packFiltersEl.innerHTML = list
      .map((f) => {
        const key = f.key || "all";
        const isActive = key === activePackFilter;
        const on = isActive ? " active" : "";
        return `<button type="button" class="clin-pack-btn${on}" aria-pressed="${isActive ? "true" : "false"}" data-pack-filter="${escapeAttr(key)}">${escapeHtml(f.label || key)}</button>`;
      })
      .join("");
  }

  function applyLastVisitUI(data, packEndpointInfo = null) {
    const byPack = { ...(data.last_visit_by_pack || {}) };
    if (packEndpointInfo && packEndpointInfo.pack) {
      if (packEndpointInfo.date) byPack[packEndpointInfo.pack] = packEndpointInfo.date;
      else delete byPack[packEndpointInfo.pack];
    }
    const effectiveAt =
      packEndpointInfo && packEndpointInfo.effective_date
        ? `${packEndpointInfo.effective_date}T00:00:00Z`
        : data.effective_last_visit_at || null;
    const source = (packEndpointInfo && packEndpointInfo.source) || data.last_visit_source || "";

    const lv = resolveLastVisitState({
      packFilter: activePackFilter,
      packLabel: data.pack_filter_label || "",
      lastVisitAt: data.last_visit_at || null,
      lastVisitByPack: byPack,
      effectiveLastVisitAt: effectiveAt,
      lastVisitSource: source,
    });

    effectiveLastVisitISO = lv.effectiveDate || null;
    syncPresetUI(lv.presetTitle);

    if (!readOnly) {
      if (lastVisitLabelEl) lastVisitLabelEl.textContent = lv.editorLabel;
      if (lastVisitNoteEl) lastVisitNoteEl.textContent = lv.sourceNote;
      if (lastVisitInput) lastVisitInput.value = lv.inputValue;
      if (visitClearBtn) visitClearBtn.disabled = !lv.canClear;
    }
  }

  function renderTimeline(data) {
    if (!trendListEl) return;
    const page = sliceTimeline(data.trend || [], showAllTimeline);
    if (!page.total) {
      trendListEl.innerHTML = emptyCoachHTML({
        kind: "entries",
        packLabel: data.pack_filter_label,
        packFilter: data.pack_filter,
      });
      if (timelineFooterEl) {
        timelineFooterEl.hidden = true;
        timelineFooterEl.innerHTML = "";
      }
      return;
    }

    trendListEl.innerHTML = page.visible
      .map((t) => {
        const notes = (t.short_notes || "").trim();
        return `
        <li class="entry-card" data-pain-band="${painBand(t.pain_level)}">
          <div class="entry-top">
            <time class="entry-when">${escapeHtml(formatWhen(t.created_at))}</time>
            ${painBadge(t.pain_level)}
          </div>
          ${notes ? `<div class="entry-notes">${escapeHtml(notes)}</div>` : ""}
          ${t.tags ? renderTagBadges(t.tags) : ""}
        </li>`;
      })
      .join("");

    if (timelineFooterEl) {
      if (page.hasMore) {
        timelineFooterEl.hidden = false;
        timelineFooterEl.innerHTML = `
          <span class="timeline-count-text">${escapeHtml(page.label)}</span>
          <button type="button" class="secondary timeline-toggle-btn no-print" data-timeline-toggle>${escapeHtml(page.buttonLabel)}</button>
        `;
      } else {
        timelineFooterEl.hidden = true;
        timelineFooterEl.innerHTML = "";
      }
    }
  }

  async function refresh() {
    const seq = ++loadSeq;
    const params = new URLSearchParams();
    if (activePatientId) {
      params.set("patient_id", activePatientId);
    }
    if (activePreset === "last_visit") {
      params.set("since_last_visit", "1");
    } else if (sinceInput?.value) {
      const d = new Date(sinceInput.value);
      if (!Number.isNaN(d.getTime())) {
        params.set("since", d.toISOString());
      }
    }
    if (activePackFilter && activePackFilter !== "all") {
      params.set("pack", activePackFilter);
    }
    const qs = params.toString();
    const url = `/api/logs/summary${qs ? `?${qs}` : ""}`;

    await ensureTagCatalog();

    try {
      const data = await api(url);
      if (seq !== loadSeq) return;
      lastSummary = data;

      if (errorEl) {
        errorEl.hidden = true;
        errorEl.textContent = "";
      }
      if (readOnly) {
        questionsCtrl.setQuestions(
          Array.isArray(data.doctor_questions) ? data.doctor_questions : [],
          { loaded: true }
        );
      } else if (!questionsCtrl.state.loaded) {
        if (Array.isArray(data.doctor_questions)) {
          questionsCtrl.setQuestions(data.doctor_questions, { loaded: true });
        } else {
          await loadDoctorQuestions();
          if (seq !== loadSeq) return;
        }
      } else if (
        Array.isArray(data.doctor_questions) &&
        !questionsCtrl.state.saving &&
        questionsCtrl.state.editingIndex === -1
      ) {
        questionsCtrl.setQuestions(data.doctor_questions, { loaded: true });
      }
      const isDoc = activeSubView === "doctor";
      if (bodyEl) bodyEl.hidden = isDoc;
      if (doctorSheetEl) doctorSheetEl.hidden = !isDoc;

      renderPackFilters(data.pack_filters);
      if (data.pack_filter) {
        activePackFilter = data.pack_filter;
      }
      syncPackFilterUI();

      let packInfo = null;
      if (!readOnly && activePackFilter && activePackFilter !== "all") {
        try {
          packInfo = await api(`/api/auth/last-visits/${encodeURIComponent(activePackFilter)}`);
        } catch {
          packInfo = null;
        }
        if (seq !== loadSeq) return;
      }
      applyLastVisitUI(data, packInfo);

      const since = data.since ? new Date(data.since) : null;
      const until = data.until ? new Date(data.until) : new Date();
      const rangeText =
        since && !Number.isNaN(since.getTime())
          ? `${data.since_source === "last_visit" ? formatCalendarDate(data.since) : since.toLocaleDateString()} – ${until.toLocaleDateString()}`
          : "Last 90 days";
      if (periodEl) {
        const bits = [rangeText];
        if (data.since_source === "last_visit") bits.push("since last visit");
        if (data.pack_filter_label) bits.push(data.pack_filter_label);
        periodEl.textContent = bits.join(" · ");
      }
      if (printMetaEl) {
        const name = data.patient_name || "Patient";
        const focus = data.pack_filter_label ? ` · Focus: ${data.pack_filter_label}` : "";
        printMetaEl.hidden = false;
        printMetaEl.textContent = `${name} · ${rangeText}${focus} · L5S1 visit summary`;
      }

      const painCount = Number(data.pain_count ?? 0);
      if (overviewEl) {
        const painStatsHTML =
          painCount > 0
            ? `
          <div class="stat"><span>Avg pain</span><strong>${Number(data.avg_pain || 0).toFixed(1)}</strong></div>
          <div class="stat"><span>Lowest</span><strong>${data.min_pain}</strong></div>
          <div class="stat"><span>Highest</span><strong>${data.max_pain}</strong></div>
          `
            : `<div class="stat stat--wide"><span>Pain readings</span><strong class="stat-muted">No pain readings</strong></div>`;
        overviewEl.innerHTML = `
          <div class="stat"><span>Entries</span><strong>${data.count ?? 0}</strong></div>
          ${painStatsHTML}
          <div class="stat"><span>Per week</span><strong>${Number(data.entries_per_week || 0).toFixed(1)}</strong></div>
          <div class="stat"><span>Partner notes</span><strong>${data.observation_count ?? 0}</strong></div>
        `;
      }

      // This period vs prior period comparison (hidden when prior period pain_count < 3)
      if (periodCompareEl) {
        const cmpHTML = renderPeriodComparisonChart(data, { idPrefix });
        periodCompareEl.hidden = !cmpHTML;
        periodCompareEl.innerHTML = cmpHTML;
      }

      // Pain-over-time trend line & daily severity calendar grid (calendar works for pain-0 too)
      if (trendChartSec && trendChartEl && calendarChartEl) {
        const trendHTML =
          painCount > 0
            ? renderPainTrendChart(data.daily || [], {
                tableId: `${idPrefix}-chart-table`,
              })
            : "";
        const calHTML = renderDailyCalendarGrid(data.daily || [], {
          idPrefix,
          since: data.since,
          until: data.until,
        });
        trendChartEl.innerHTML = trendHTML;
        calendarChartEl.innerHTML = calHTML;
        if (trendHTML || calHTML) {
          trendChartSec.hidden = false;
          if (trendHeadingEl) {
            trendHeadingEl.textContent = trendHTML ? "Pain over time" : "Daily activity";
          }
          if (trendViewTabsEl) {
            trendViewTabsEl.hidden = !(trendHTML && calHTML);
          }
          setTrendTab(trendHTML ? activeTrendTab : "calendar");
        } else {
          trendChartSec.hidden = true;
        }
      }

      // Pain histogram
      if (histEl) {
        histEl.innerHTML =
          painCount > 0
            ? renderPainHistogram(data.pain_histogram || [])
            : `<p class="muted empty-inline">No pain readings in this period.</p>`;
      }

      // Timing patterns: time-of-day & day-of-week (hidden when pain_count < 5)
      if (timingSecEl && timingEl) {
        const timingHTML = renderTimingPatternsChart(data.trend || [], {
          idPrefix,
          painCount,
        });
        timingSecEl.hidden = !timingHTML;
        timingEl.innerHTML = timingHTML;
      }

      // Tags in period + Pain by tag lollipop + Weekly tag frequency mini-bars
      if (tagsHeadingEl) {
        tagsHeadingEl.textContent = data.pack_filter_label
          ? `Tags in period · ${data.pack_filter_label}`
          : "Tags in period";
      }
      if (tagsEl) {
        const groups = data.tag_groups || [];
        const counts = data.tag_counts || {};
        const empty = !groups.length && !Object.keys(counts).length;
        if (empty && data.pack_filter_label) {
          tagsEl.innerHTML = `<p class="muted empty-inline">No ${escapeHtml(data.pack_filter_label)} tags in this period. Switch to <strong>All conditions</strong> or tag check-ins with this pack.</p>`;
        } else {
          tagsEl.innerHTML = renderGroupedTagCounts(groups, counts);
        }
      }
      if (tagPainEl) {
        const tagPainHTML = renderTagPainLollipopChart(data.tag_pain_stats || [], {
          painCount,
          overallAvgPain: data.avg_pain,
          labelForTag,
          tableId: `${idPrefix}-tag-pain-table`,
        });
        tagPainEl.hidden = !tagPainHTML;
        tagPainEl.innerHTML = tagPainHTML;
      }
      if (tagFreqEl) {
        const tagFreqHTML = renderWeeklyTagFrequencyChart(
          data.trend || [],
          data.tag_counts || {},
          {
            idPrefix,
            labelForTag,
            since: data.since,
            until: data.until,
            isSevenDayPreset: activePreset === "7",
            expandedByDefault: painCount === 0,
          }
        );
        tagFreqEl.hidden = !tagFreqHTML;
        tagFreqEl.innerHTML = tagFreqHTML;
      }

      // Care partner notes
      if (obsListEl) {
        const obs = data.observations || [];
        if (!obs.length) {
          obsListEl.innerHTML = emptyCoachHTML({
            kind: "observations",
            packLabel: data.pack_filter_label,
            packFilter: data.pack_filter,
          });
        } else {
          obsListEl.innerHTML = obs
            .map((o) => {
              const who = o.author_name || "Partner";
              const notes = (o.short_notes || "").trim();
              return `
              <li class="entry-card entry-card--observation" data-pain-band="${painBand(o.pain_level)}">
                <div class="entry-top">
                  <time class="entry-when">${escapeHtml(formatWhen(o.created_at))}</time>
                  ${painBadge(o.pain_level)}
                  <span class="badge badge-obs">${escapeHtml(who)}</span>
                </div>
                ${notes ? `<div class="entry-notes">${escapeHtml(notes)}</div>` : ""}
                ${o.tags ? renderTagBadges(o.tags) : ""}
              </li>`;
            })
            .join("");
        }
      }

      // Timeline with "Showing 40 of N — Show all"
      renderTimeline(data);

      // Keep one-page Doctor sheet in sync with latest summary data
      renderDoctorSheet();
    } catch (err) {
      if (seq !== loadSeq) return;
      lastSummary = null;
      if (errorEl) {
        errorEl.hidden = false;
        errorEl.textContent = err.message || "Could not load summary";
      }
      if (bodyEl) bodyEl.hidden = true;
      if (doctorSheetEl) doctorSheetEl.hidden = true;
    }
  }

  async function saveLastVisit() {
    if (readOnly) return;
    const raw = (lastVisitInput?.value || "").trim();
    visitStatusEl?.classList.remove("error");
    if (visitStatusEl) visitStatusEl.textContent = "Saving…";
    try {
      const isPack = Boolean(activePackFilter && activePackFilter !== "all");
      if (isPack) {
        if (!raw) {
          await clearLastVisit();
          return;
        }
        const data = await api(`/api/auth/last-visits/${encodeURIComponent(activePackFilter)}`, {
          method: "PUT",
          body: { date: raw },
        });
        if (visitStatusEl) visitStatusEl.textContent = "Condition visit date saved";
        if (lastSummary) {
          lastSummary.last_visit_by_pack = data.last_visit_by_pack || {};
          lastSummary.last_visit_at = data.last_visit_at;
        }
      } else {
        const data = await api("/api/auth/profile", {
          method: "PATCH",
          body: { last_visit_at: raw || "" },
        });
        if (lastVisitInput) {
          lastVisitInput.value = data.last_visit_at ? calendarDateInput(data.last_visit_at) : "";
        }
        if (visitStatusEl) {
          visitStatusEl.textContent = raw ? "Last visit date saved" : "Last visit date cleared";
        }
        if (lastSummary) {
          lastSummary.last_visit_at = data.last_visit_at;
        }
      }
      await refresh();
    } catch (err) {
      if (visitStatusEl) {
        visitStatusEl.textContent = err.message || "Could not save";
        visitStatusEl.classList.add("error");
      }
    }
  }

  async function clearLastVisit() {
    if (readOnly) return;
    visitStatusEl?.classList.remove("error");
    if (visitStatusEl) visitStatusEl.textContent = "Clearing…";
    try {
      const isPack = Boolean(activePackFilter && activePackFilter !== "all");
      if (isPack) {
        await api(`/api/auth/last-visits/${encodeURIComponent(activePackFilter)}`, {
          method: "DELETE",
        });
        if (visitStatusEl) visitStatusEl.textContent = "Condition visit date cleared";
      } else {
        await api("/api/auth/profile", {
          method: "PATCH",
          body: { last_visit_at: "" },
        });
        if (visitStatusEl) visitStatusEl.textContent = "Last visit date cleared";
      }
      if (lastVisitInput) lastVisitInput.value = "";
      await refresh();
    } catch (err) {
      if (visitStatusEl) {
        visitStatusEl.textContent = err.message || "Could not clear";
        visitStatusEl.classList.add("error");
      }
    }
  }

  async function shareSummary() {
    const data = lastSummary;
    if (!data) return;
    const name = data.patient_name || "Patient";
    const text = buildShareSummaryText(data, labelForTag);
    try {
      if (navigator.share) {
        await navigator.share({ title: `L5S1 summary — ${name}`, text });
        return;
      }
    } catch {
      /* user cancelled or failed — fall through to clipboard */
    }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        if (visitStatusEl) {
          visitStatusEl.classList.remove("error");
          visitStatusEl.textContent = "Summary copied to clipboard";
        }
        return;
      }
    } catch {
      /* clipboard unavailable — open in-app dialog */
    }
    await appShareText({
      title: "Share summary",
      message: "Select or copy the visit summary below.",
      label: "Visit summary",
      text,
      copyLabel: "Copy",
      closeLabel: "Close",
    });
  }

  function load(patientId = null) {
    if (patientId !== activePatientId) {
      activePatientId = patientId || null;
      activePreset = "90";
      activePackFilter = "all";
      activeTrendTab = "trend";
      showAllTimeline = false;
      questionsCtrl.reset();
      if (sinceInput) sinceInput.value = "";
      if (datesToggleBtn) datesToggleBtn.setAttribute("aria-expanded", "false");
      if (datesPanelEl) datesPanelEl.hidden = true;
      if (visitStatusEl) {
        visitStatusEl.textContent = "";
        visitStatusEl.classList.remove("error");
      }
    }
    syncPresetUI();
    return refresh();
  }

  function reset() {
    lastSummary = null;
    activeTrendTab = "trend";
    questionsCtrl.reset();
    setSubView("summary");
  }

  syncPresetUI();
  return { load, refresh, reset };
}

function buildSummaryShellHTML(idPrefix, readOnly) {
  const datesPanelId = `${escapeAttr(idPrefix)}-dates-panel`;
  const lastVisitEditorHTML = readOnly
    ? ""
    : `
      <div class="clin-last-visit-block" data-sum="last-visit-editor">
        <p class="field-hint clin-visit-source" data-sum="last-visit-note"></p>
        <div class="clin-visit-row">
          <label class="clin-visit-label">
            <span data-sum="last-visit-label">Last visit date (default)</span>
            <input type="date" data-sum="last-visit-input" />
          </label>
          <button type="button" class="ghost clin-visit-btn" data-sum="btn-visit-today">Today</button>
          <button type="button" class="secondary clin-visit-btn" data-sum="btn-visit-save">Save</button>
          <button type="button" class="ghost clin-visit-btn" data-sum="btn-visit-clear">Clear</button>
        </div>
        <p class="status" role="status" data-sum="visit-status"></p>
      </div>
    `;

  const summaryTabId = `${escapeAttr(idPrefix)}-tab-summary`;
  const doctorTabId = `${escapeAttr(idPrefix)}-tab-doctor`;
  const summaryPaneId = `${escapeAttr(idPrefix)}-pane-summary`;
  const doctorPaneId = `${escapeAttr(idPrefix)}-pane-doctor`;
  const trendTabId = `${escapeAttr(idPrefix)}-tab-trend`;
  const calTabId = `${escapeAttr(idPrefix)}-tab-calendar`;
  const trendPaneId = `${escapeAttr(idPrefix)}-pane-trend`;
  const calPaneId = `${escapeAttr(idPrefix)}-pane-calendar`;

  return `
    <div class="clin-view-tabs no-print" data-sum="view-tabs" role="tablist" aria-label="Summary format">
      <button type="button" class="clin-view-tab active" id="${summaryTabId}" role="tab" aria-selected="true" aria-controls="${summaryPaneId}" tabindex="0" data-sum-view="summary">Visit summary</button>
      <button type="button" class="clin-view-tab" id="${doctorTabId}" role="tab" aria-selected="false" aria-controls="${doctorPaneId}" tabindex="-1" data-sum-view="doctor">Doctor sheet</button>
    </div>

    <p class="period-label no-print-doctor" data-sum="period-label">Last 90 days</p>
    <p class="clin-print-meta print-only no-print-doctor" data-sum="print-meta" hidden></p>

    <div class="clin-toolbar no-print">
      <div class="clin-presets" data-sum="presets" role="group" aria-label="Date range">
        <button type="button" data-preset="last_visit" data-sum="preset-last-visit" aria-pressed="false" title="Since saved last visit date">Last visit</button>
        <button type="button" data-days="7" aria-pressed="false">7 days</button>
        <button type="button" data-days="30" aria-pressed="false">30 days</button>
        <button type="button" data-days="90" class="active" aria-pressed="true">90 days</button>
      </div>
      <div class="clin-actions">
        <button type="button" class="secondary" data-sum="btn-print" title="Print or save as PDF">Print</button>
        <button type="button" class="secondary" data-sum="btn-share" title="Share summary">Share</button>
      </div>
    </div>

    <div class="clin-dates-disclosure no-print">
      <button type="button" class="when-toggle" data-sum="dates-toggle" aria-expanded="false" aria-controls="${datesPanelId}">
        <span>Dates</span>
        <svg class="tag-group-chevron" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" focusable="false"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
      <div class="when-panel clin-dates-panel" id="${datesPanelId}" data-sum="dates-panel" hidden>
        ${lastVisitEditorHTML}
        <label class="clin-custom-since-label">
          Custom from date
          <input type="datetime-local" data-sum="since-input" />
        </label>
        <button type="button" class="secondary wide" data-sum="btn-custom-refresh">Apply custom range</button>
      </div>
    </div>

    <div class="clin-pack-filters no-print" data-sum="pack-filters" role="group" aria-label="Condition focus"></div>

    <p class="status error" role="alert" data-sum="error" hidden></p>

    <div id="${summaryPaneId}" role="tabpanel" aria-labelledby="${summaryTabId}" data-sum="body">
      <div class="section-title clin-first-section"><h3>Overview</h3></div>
      <div class="summary-grid" data-sum="overview"></div>
      <div class="period-compare-panel" data-sum="period-compare" hidden></div>

      <div data-sum="trend-chart-section" hidden>
        <div class="section-title section-title--split">
          <h3 data-sum="trend-heading">Pain over time</h3>
          <div class="chart-subtabs no-print" data-sum="trend-view-tabs" role="tablist" aria-label="Daily chart view">
            <button type="button" class="chart-subtab active" id="${trendTabId}" role="tab" aria-selected="true" aria-controls="${trendPaneId}" tabindex="0" data-trend-view="trend">Trend line</button>
            <button type="button" class="chart-subtab" id="${calTabId}" role="tab" aria-selected="false" aria-controls="${calPaneId}" tabindex="-1" data-trend-view="calendar">Calendar</button>
          </div>
        </div>
        <div class="trend-chart-panel" id="${trendPaneId}" role="tabpanel" aria-labelledby="${trendTabId}" data-sum="trend-chart"></div>
        <div class="trend-chart-panel" id="${calPaneId}" role="tabpanel" aria-labelledby="${calTabId}" data-sum="calendar-chart" hidden></div>
      </div>

      <div class="section-title"><h3>Pain distribution</h3></div>
      <div class="hist-panel" data-sum="histogram"></div>

      <div data-sum="timing-section" hidden>
        <div class="section-title"><h3>Timing patterns</h3></div>
        <div class="timing-panel" data-sum="timing-patterns"></div>
      </div>

      <div class="section-title"><h3 data-sum="tags-heading">Tags in period</h3></div>
      <div class="clin-tags-panel" data-sum="tags"></div>
      <div class="clin-tag-pain-panel" data-sum="tag-pain" hidden></div>
      <div class="clin-tag-freq-panel" data-sum="tag-freq" hidden></div>

      <div class="section-title"><h3>Care partner notes</h3></div>
      <ul class="entry-list clin-obs-list" data-sum="observations"></ul>

      <div class="section-title"><h3>Timeline</h3></div>
      <ul class="entry-list" data-sum="trend-list"></ul>
      <div class="timeline-footer" data-sum="timeline-footer" hidden></div>
    </div>

    <div id="${doctorPaneId}" role="tabpanel" aria-labelledby="${doctorTabId}" data-sum="doctor-sheet" class="doctor-sheet-wrap" hidden></div>
  `;
}

function emptyCoachHTML({ kind, packLabel, packFilter }) {
  const focus = packLabel || packFilter;
  if (focus) {
    const what = kind === "observations" ? "partner notes" : "check-ins";
    return `<li class="empty-state empty-state--plain clin-empty-coach">
      <p>No ${what} with <strong>${escapeHtml(focus)}</strong> tags in this period.</p>
      <p class="muted">Try <strong>All conditions</strong>, or tag entries with this pack on Home / Partner so they show up in a focused visit.</p>
    </li>`;
  }
  if (kind === "observations") {
    return `<li class="empty-state empty-state--plain">No partner observations in this period.</li>`;
  }
  return `<li class="empty-state empty-state--plain">No patient entries in this period.</li>`;
}

function renderGroupedTagCounts(groups, fallbackCounts) {
  if (Array.isArray(groups) && groups.length) {
    return groups
      .map((g) => {
        const chips = (g.tags || [])
          .map((t) => {
            const key = t.key;
            const n = t.count;
            const label = labelForTag(key);
            return `<span class="tag-badge tag-badge--count" data-tag="${escapeAttr(key)}">${escapeHtml(label)}<span class="tag-badge-count">${n}</span></span>`;
          })
          .join("");
        if (!chips) return "";
        return `<div class="tag-group clin-tag-group">
          <div class="tag-group-label">${escapeHtml(g.label || g.key)}</div>
          <div class="tag-badges tag-badges--wrap">${chips}</div>
        </div>`;
      })
      .join("");
  }
  return renderTagCountBadges(fallbackCounts || {});
}

function renderPainHistogram(hist) {
  const max = Math.max(1, ...hist.slice(1, 11));
  const bars = [];
  for (let i = 1; i <= 10; i++) {
    const n = hist[i] || 0;
    const barH = n > 0 ? Math.max(4, Math.round((n / max) * 100)) : 2;
    const y = 100 - barH;
    const band = painBand(i);
    bars.push(`
      <div class="hist-col" title="Pain ${i}: ${n} entries">
        <div class="hist-bar-wrap">
          <svg class="hist-bar-svg" viewBox="0 0 10 100" preserveAspectRatio="none" aria-hidden="true">
            <rect class="hist-bar-rect hist-bar-rect--${band} hist-bar-fill hist-bar--${band}" x="0" y="${y}" width="10" height="${barH}" rx="2" />
          </svg>
        </div>
        <span class="hist-label">${i}</span>
        <span class="hist-count">${n || ""}</span>
      </div>`);
  }
  return `<div class="pain-histogram">${bars.join("")}</div>`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

function escapeAttr(s) {
  return escapeHtml(s).replace(/`/g, "");
}
