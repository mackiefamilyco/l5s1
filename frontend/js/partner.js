import { activateModal, bindTablistKeyboard } from "./a11y.js";
import { api } from "./api.js";
import { createSummaryView } from "./clinician.js";
import { appConfirm } from "./dialog.js";
import {
  autoOpenPatientId,
  canEditObservation,
  canWriteObservation,
  isValidPainSelection,
  painBand,
  runExclusive,
} from "./helpers.js";
import { createPainPicker, createWhenPicker } from "./patient.js";
import { ensureTagCatalog, formatWhen, painBadge, renderTagBadges } from "./tags.js";

let currentUserId = null;
let selectedPatientId = null;
let activeSubtab = "timeline"; // timeline | summary
let partnerSummaryView = null;
let patientsCache = [];
const refreshState = { busy: false };
const obsSaving = { busy: false };
const obsEditSaving = { busy: false };
const obsDeleting = new Set();
let refreshQueued = false;
const obsSelectedTags = new Set();
let editingObs = null; // { id, patient_id }
let obsEditPainPicker = null;
let obsEditWhenPicker = null;
let releaseObsEditModal = null;

export function setPartnerCurrentUser(userId) {
  currentUserId = userId || null;
  if (!currentUserId) {
    selectedPatientId = null;
    activeSubtab = "timeline";
  }
}

export function initPartner() {
  document.getElementById("btn-save-obs")?.addEventListener("click", saveObservation);
  document.getElementById("btn-grant")?.addEventListener("click", grantAccess);
  document.getElementById("obs-tag-picker")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-tag]");
    if (!btn) return;
    const tag = btn.dataset.tag;
    if (obsSelectedTags.has(tag)) {
      obsSelectedTags.delete(tag);
      btn.classList.remove("selected");
      btn.setAttribute("aria-pressed", "false");
    } else {
      obsSelectedTags.add(tag);
      btn.classList.add("selected");
      btn.setAttribute("aria-pressed", "true");
    }
  });
  document.querySelector("#share-details > summary")?.addEventListener("click", () => {
    document.getElementById("share-details").dataset.touched = "1";
  });
  document.getElementById("granted-list")?.addEventListener("click", onGrantedClick);
  document.getElementById("partner-patients")?.addEventListener("click", (e) => {
    const sumBtn = e.target.closest("[data-patient-summary]");
    if (sumBtn) {
      void openPatient(sumBtn.dataset.patientSummary, "summary");
      return;
    }
    const btn = e.target.closest("[data-patient]");
    if (btn) void openPatient(btn.dataset.patient, "timeline");
  });
  const subtabs = document.querySelector(".partner-subtabs");
  subtabs?.addEventListener("click", (e) => {
    const tab = e.target.closest("button[data-partner-subtab]");
    if (!tab) return;
    setPartnerSubtab(tab.dataset.partnerSubtab);
  });
  bindTablistKeyboard(subtabs, (tab) => setPartnerSubtab(tab.dataset.partnerSubtab));
  document.getElementById("partner-logs")?.addEventListener("click", onPartnerLogsClick);
  wireObsEditSheet();
}

function ensurePartnerSummaryView() {
  if (partnerSummaryView) return partnerSummaryView;
  const pane = document.getElementById("partner-summary-pane");
  if (!pane) return null;
  partnerSummaryView = createSummaryView({
    container: pane,
    idPrefix: "partner-sum",
    readOnly: true,
    onPrint: () => {
      document.body.classList.add("print-partner-summary");
      const cleanup = () => document.body.classList.remove("print-partner-summary");
      window.addEventListener("afterprint", cleanup, { once: true });
      window.print();
      setTimeout(cleanup, 1500);
    },
  });
  return partnerSummaryView;
}

function setPartnerSubtab(next) {
  activeSubtab = next === "summary" ? "summary" : "timeline";
  document.querySelectorAll(".partner-subtab").forEach((b) => {
    const on = b.dataset.partnerSubtab === activeSubtab;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
    b.setAttribute("tabindex", on ? "0" : "-1");
  });
  const tlPane = document.getElementById("partner-timeline-pane");
  const sumPane = document.getElementById("partner-summary-pane");
  if (tlPane) tlPane.hidden = activeSubtab !== "timeline";
  if (sumPane) sumPane.hidden = activeSubtab !== "summary";
  if (activeSubtab === "summary" && selectedPatientId) {
    ensurePartnerSummaryView()?.load(selectedPatientId);
  }
}

/**
 * Reload everything on the Partner tab. Called on startup and every time the
 * tab is switched to (including after tapping a push alert).
 */
export async function refreshPartner() {
  if (refreshState.busy) {
    refreshQueued = true; // run once more after the current pass
    return;
  }
  await runExclusive(refreshState, async () => {
    await Promise.all([loadPatients(), loadGranted()]);
  });
  if (refreshQueued) {
    refreshQueued = false;
    await refreshPartner();
  }
}

async function loadPatients() {
  const box = document.getElementById("partner-patients");
  try {
    const data = await api("/api/partner/patients");
    const patients = data.patients || [];
    patientsCache = patients;
    const detail = document.getElementById("partner-detail");
    if (!patients.length) {
      selectedPatientId = null;
      if (detail) detail.hidden = true;
      box.innerHTML = "<p class='empty-state'>No linked patients yet. Ask them to grant you access.</p>";
      return;
    }
    const single = autoOpenPatientId(patients);
    const label = (p) => `${escapeHtml(p.patient_email || p.patient_id)} ${p.can_write ? "· can write" : "· read only"}`;
    if (single) {
      // One person linked: no extra tap, go straight to the timeline.
      box.innerHTML = `<p class="muted partner-single">Viewing <strong>${label(patients[0])}</strong></p>`;
      await openPatient(single);
      return;
    }
    box.innerHTML = patients
      .map(
        (p) => `
      <div class="patient-chip">
        <span>${label(p)}</span>
        <div class="patient-chip-actions">
          <button type="button" class="secondary" data-patient="${escapeAttr(p.patient_id)}">${p.patient_id === selectedPatientId && activeSubtab === "timeline" ? "Refresh" : "Timeline"}</button>
          <button type="button" class="secondary" data-patient-summary="${escapeAttr(p.patient_id)}">Visit summary</button>
        </div>
      </div>`
      )
      .join("");
    // Keep the open timeline fresh if the link still exists; otherwise close it.
    if (selectedPatientId && patients.some((p) => p.patient_id === selectedPatientId)) {
      await openPatient(selectedPatientId, activeSubtab);
    } else {
      selectedPatientId = null;
      if (detail) detail.hidden = true;
    }
  } catch (err) {
    box.innerHTML = `<p class="status error">${escapeHtml(err.message)}</p>`;
  }
}

/** People who can see MY log, with a Revoke button each. */
async function loadGranted() {
  const box = document.getElementById("granted-list");
  const details = document.getElementById("share-details");
  if (!box) return;
  try {
    const data = await api("/api/partner/granted");
    const rows = data.partners || [];
    if (!rows.length) {
      box.innerHTML = `<p class="muted">Nobody can see your log yet.</p>`;
    } else {
      box.innerHTML = `<p class="field-label">Can see my log</p>` + rows
        .map((r) => {
          const name = r.display_name || r.username || r.partner_id;
          return `<div class="granted-row">
            <span>${escapeHtml(name)} ${r.can_write ? "· can write" : "· read only"}</span>
            <button type="button" class="ghost" data-revoke="${escapeAttr(r.partner_id)}" data-name="${escapeAttr(name)}" aria-label="Revoke access for ${escapeAttr(name)}">Revoke</button>
          </div>`;
        })
        .join("");
    }
    // Collapse the form once someone is linked; keep it reachable.
    if (details && !details.dataset.touched) {
      details.open = rows.length === 0 && patientsCache.length === 0;
    }
  } catch (err) {
    box.innerHTML = `<p class="status error">${escapeHtml(err.message)}</p>`;
  }
}

async function onGrantedClick(e) {
  const btn = e.target.closest("button[data-revoke]");
  if (!btn) return;
  const name = btn.dataset.name || "this person";
  const ok = await appConfirm({
    title: "Revoke access?",
    message: `${name} will no longer be able to see your log or add observations.`,
    confirmLabel: "Revoke",
    variant: "danger",
  });
  if (!ok) return;
  const status = document.getElementById("grant-status");
  try {
    await api(`/api/partner/grant/${encodeURIComponent(btn.dataset.revoke)}`, { method: "DELETE" });
    if (status) {
      status.textContent = "Access revoked";
      status.classList.remove("error");
    }
    await loadGranted();
  } catch (err) {
    if (status) {
      status.textContent = err.message || "Could not revoke";
      status.classList.add("error");
    }
  }
}

async function openPatient(id, subtab = activeSubtab) {
  if (selectedPatientId !== id) obsSelectedTags.clear();
  selectedPatientId = id;
  document.getElementById("partner-detail").hidden = false;
  setPartnerSubtab(subtab);
  const list = document.getElementById("partner-logs");
  const link = patientsCache.find((p) => p.patient_id === id);
  const writable = canWriteObservation(link);
  const composer = document.getElementById("obs-composer");
  const note = document.getElementById("obs-readonly-note");
  if (composer) composer.hidden = !writable;
  if (note) note.hidden = writable;
  await ensureTagCatalog();
  if (writable) await loadPatientTags(id);
  try {
    const data = await api(`/api/partner/patients/${id}/logs`);
    const logs = data.logs || [];
    if (!logs.length) {
      list.innerHTML = `<li class="empty-state empty-state--plain">No logs yet.</li>`;
      return;
    }
    list.innerHTML = logs
      .map((l) => {
        const notes = (l.short_notes || "").trim();
        const pain = Number(l.pain_level) || 0;
        const band = painBand(pain);
        const when = formatWhen(l.created_at);
        const ownEditable = canEditObservation(l, currentUserId, link);
        const obsDataAttr = ownEditable
          ? ` data-obs="${escapeAttr(
              JSON.stringify({
                id: l.id,
                patient_id: id,
                short_notes: l.short_notes || "",
                pain_level: pain,
                created_at: l.created_at || "",
              })
            )}"`
          : "";
        const obsActions = ownEditable
          ? `<div class="entry-actions">
              <button type="button" class="entry-act" data-obs-act="edit" aria-label="Edit observation from ${escapeAttr(when)}">Edit</button>
              <button type="button" class="entry-act entry-act--danger" data-obs-act="delete" aria-label="Delete observation from ${escapeAttr(when)}">Delete</button>
            </div>`
          : "";
        return `
      <li class="entry-card ${l.is_observation ? "obs" : ""}" data-pain-band="${band}"${obsDataAttr}>
        <div class="entry-top">
          <time class="entry-when">${escapeHtml(when)}</time>
          ${painBadge(pain)}
          ${l.is_observation ? '<span class="badge obs-badge">Observation</span>' : ""}
        </div>
        ${notes ? `<div class="entry-notes">${escapeHtml(notes)}</div>` : `<div class="entry-notes muted">No notes</div>`}
        ${l.tags ? renderTagBadges(l.tags) : ""}
        ${obsActions}
      </li>`;
      })
      .join("");
  } catch (err) {
    list.innerHTML = `<li class="status error">${escapeHtml(err.message)}</li>`;
  }
}

async function loadPatientTags(patientId) {
  const picker = document.getElementById("obs-tag-picker");
  if (!picker) return;
  try {
    const data = await api(`/api/partner/patients/${encodeURIComponent(patientId)}/tags`);
    const groups = data.groups || [];
    if (groups.length) {
      picker.innerHTML = groups
        .map((g) => {
          const chips = (g.tags || [])
            .map((t) => {
              const key = t.key;
              const label = t.label || key;
              const on = obsSelectedTags.has(key);
              return `<button type="button"${on ? ' class="selected"' : ""} aria-pressed="${on ? "true" : "false"}" data-tag="${escapeAttr(key)}">${escapeHtml(label)}</button>`;
            })
            .join("");
          if (!chips) return "";
          return `<div class="tag-group" data-pack="${escapeAttr(g.key)}">
            <div class="tag-group-label">${escapeHtml(g.label || g.key)}</div>
            <div class="tag-group-chips tags">${chips}</div>
          </div>`;
        })
        .join("");
      return;
    }
    const tags = data.tags || [];
    if (!tags.length) {
      picker.innerHTML = `<span class="muted">No tags for this patient yet — they can enable packs in Profile.</span>`;
      return;
    }
    picker.innerHTML = `<div class="tag-group-chips tags">${tags
      .map((t) => {
        const on = obsSelectedTags.has(t.key);
        return `<button type="button"${on ? ' class="selected"' : ""} aria-pressed="${on ? "true" : "false"}" data-tag="${escapeAttr(t.key)}">${escapeHtml(t.label || t.key)}</button>`;
      })
      .join("")}</div>`;
  } catch {
    picker.innerHTML = `<span class="muted">Could not load tags</span>`;
  }
}

async function saveObservation() {
  const status = document.getElementById("obs-status");
  const link = patientsCache.find((p) => p.patient_id === selectedPatientId);
  if (!canWriteObservation(link)) {
    status.textContent = "Read-only access";
    status.classList.add("error");
    return;
  }
  if (!selectedPatientId) {
    status.textContent = "Select a patient first";
    status.classList.add("error");
    return;
  }
  if (obsSaving.busy) return;
  obsSaving.busy = true;
  const saveBtn = document.getElementById("btn-save-obs");
  if (saveBtn) saveBtn.disabled = true;
  status.classList.remove("error");
  status.textContent = "Saving…";
  try {
    await api(`/api/partner/patients/${selectedPatientId}/observations`, {
      method: "POST",
      body: {
        short_notes: document.getElementById("obs-notes").value,
        tags: [...obsSelectedTags].join(","),
      },
    });
    status.textContent = "Observation saved";
    document.getElementById("obs-notes").value = "";
    obsSelectedTags.clear();
    document.querySelectorAll("#obs-tag-picker button.selected").forEach((b) => {
      b.classList.remove("selected");
      b.setAttribute("aria-pressed", "false");
    });
    await openPatient(selectedPatientId);
  } catch (err) {
    status.textContent = err.message;
    status.classList.add("error");
  } finally {
    obsSaving.busy = false;
    if (saveBtn) saveBtn.disabled = false;
  }
}

async function grantAccess() {
  const status = document.getElementById("grant-status");
  status.classList.remove("error");
  try {
    await api("/api/partner/grant", {
      method: "POST",
      body: {
        partner_username: document.getElementById("grant-username").value,
        can_write: document.getElementById("grant-write").checked,
      },
    });
    status.textContent = "Access granted";
    document.getElementById("grant-username").value = "";
    await loadGranted();
  } catch (err) {
    status.textContent = err.message;
    status.classList.add("error");
  }
}

/* ——— Author-only observation edit / delete ——— */

function onPartnerLogsClick(e) {
  const btn = e.target.closest("button[data-obs-act]");
  if (!btn) return;
  const row = btn.closest("li[data-obs]");
  if (!row) return;
  let obs;
  try {
    obs = JSON.parse(row.dataset.obs || "{}");
  } catch {
    return;
  }
  if (!obs.id || !obs.patient_id) return;
  if (btn.dataset.obsAct === "edit") {
    openObsEditSheet(obs);
  } else if (btn.dataset.obsAct === "delete") {
    void deleteObservation(obs);
  }
}

async function deleteObservation(obs) {
  const key = `${obs.patient_id}:${obs.id}`;
  if (obsDeleting.has(key)) return;
  obsDeleting.add(key);
  try {
    const ok = await appConfirm({
      title: "Delete observation?",
      message: "This observation will be removed from the timeline. This cannot be undone.",
      confirmLabel: "Delete",
      variant: "danger",
    });
    if (!ok) return;
    const status = document.getElementById("obs-status");
    try {
      await api(
        `/api/partner/patients/${encodeURIComponent(obs.patient_id)}/observations/${encodeURIComponent(obs.id)}`,
        { method: "DELETE" }
      );
      if (status) {
        status.textContent = "Observation deleted";
        status.classList.remove("error");
      }
      await openPatient(obs.patient_id);
    } catch (err) {
      if (status) {
        status.textContent = err.message || "Delete failed";
        status.classList.add("error");
      }
    }
  } finally {
    obsDeleting.delete(key);
  }
}

function wireObsEditSheet() {
  const sheet = document.getElementById("obs-edit-sheet");
  if (!sheet || sheet.dataset.wired) return;
  sheet.dataset.wired = "1";

  obsEditPainPicker = createPainPicker(
    document.getElementById("obs-edit-pain-picker"),
    document.getElementById("obs-edit-pain-value")
  );
  obsEditWhenPicker = createWhenPicker({
    toggleBtn: document.getElementById("btn-obs-edit-when-toggle"),
    labelEl: document.getElementById("obs-edit-when-label"),
    panelEl: document.getElementById("obs-edit-when-panel"),
    inputEl: document.getElementById("obs-edit-created-at"),
    resetBtn: document.getElementById("btn-obs-edit-when-reset"),
    mode: "edit",
  });

  sheet.querySelectorAll("[data-obs-edit-dismiss]").forEach((el) => {
    el.addEventListener("click", closeObsEditSheet);
  });
  document.getElementById("btn-obs-edit-save")?.addEventListener("click", saveObsEditSheet);
}

function openObsEditSheet(obs) {
  editingObs = { id: obs.id, patient_id: obs.patient_id };
  const when = document.getElementById("obs-edit-when");
  if (when) when.textContent = obs.created_at ? formatWhen(obs.created_at) : "";
  const notes = document.getElementById("obs-edit-notes");
  if (notes) notes.value = obs.short_notes || "";
  obsEditPainPicker?.setValue(obs.pain_level != null ? Number(obs.pain_level) : 0);
  obsEditWhenPicker?.setOriginal(obs.created_at || "");
  const st = document.getElementById("obs-edit-status");
  if (st) {
    st.textContent = "";
    st.classList.remove("error");
  }
  const sheet = document.getElementById("obs-edit-sheet");
  if (sheet) {
    sheet.hidden = false;
    document.body.classList.add("dialog-open");
    releaseObsEditModal?.({ restoreFocus: false });
    const panel = sheet.querySelector(".entry-edit-panel") || sheet;
    releaseObsEditModal = activateModal(panel, {
      onEscape: closeObsEditSheet,
      initialFocus: notes,
    });
  }
}

function closeObsEditSheet() {
  const sheet = document.getElementById("obs-edit-sheet");
  if (sheet) sheet.hidden = true;
  document.body.classList.remove("dialog-open");
  const release = releaseObsEditModal;
  releaseObsEditModal = null;
  release?.({ restoreFocus: true });
  editingObs = null;
}

function saveObsEditSheet() {
  return runExclusive(obsEditSaving, doSaveObsEditSheet);
}

async function doSaveObsEditSheet() {
  if (!editingObs) return;
  const st = document.getElementById("obs-edit-status");
  const btn = document.getElementById("btn-obs-edit-save");
  const notesVal = (document.getElementById("obs-edit-notes")?.value || "").trim();
  if (!notesVal) {
    if (st) {
      st.textContent = "Observation note cannot be empty.";
      st.classList.add("error");
    }
    return;
  }
  const painLevel = obsEditPainPicker ? obsEditPainPicker.getValue() : 0;
  if (!isValidPainSelection(painLevel)) {
    if (st) {
      st.textContent = "Choose a pain level (1–10) or \"No pain / not about pain\".";
      st.classList.add("error");
    }
    return;
  }
  const changedWhen = obsEditWhenPicker ? obsEditWhenPicker.getChangedUTC() : null;
  if (changedWhen && typeof changedWhen === "object" && changedWhen.invalid) {
    if (st) {
      st.textContent = "Enter a valid date and time, or tap \"Keep original time\".";
      st.classList.add("error");
    }
    return;
  }
  st?.classList.remove("error");
  if (st) st.textContent = "Saving…";
  const idleLabel = btn ? btn.textContent : "";
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Saving…";
  }
  try {
    const body = {
      short_notes: notesVal,
      pain_level: painLevel,
    };
    if (typeof changedWhen === "string" && changedWhen) {
      body.created_at = changedWhen;
    }
    const { patient_id: patientId, id: obsId } = editingObs;
    await api(
      `/api/partner/patients/${encodeURIComponent(patientId)}/observations/${encodeURIComponent(obsId)}`,
      { method: "PATCH", body }
    );
    closeObsEditSheet();
    await openPatient(patientId);
    const obsSt = document.getElementById("obs-status");
    if (obsSt) {
      obsSt.textContent = "Observation updated";
      obsSt.classList.remove("error");
    }
  } catch (err) {
    if (st) {
      st.textContent = err.message || "Update failed";
      st.classList.add("error");
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = idleLabel;
    }
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

function escapeAttr(s) {
  return escapeHtml(s);
}
