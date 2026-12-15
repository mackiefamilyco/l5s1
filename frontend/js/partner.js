import { api } from "./api.js";
import { appConfirm } from "./dialog.js";
import { autoOpenPatientId, canWriteObservation, runExclusive } from "./helpers.js";
import { ensureTagCatalog, formatWhen, painBadge, renderTagBadges } from "./tags.js";

let selectedPatientId = null;
let patientsCache = [];
const refreshState = { busy: false };
const obsSaving = { busy: false };
let refreshQueued = false;
const obsSelectedTags = new Set();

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
    const btn = e.target.closest("[data-patient]");
    if (btn) openPatient(btn.dataset.patient);
  });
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
        <button type="button" class="secondary" data-patient="${escapeAttr(p.patient_id)}">${p.patient_id === selectedPatientId ? "Refresh" : "Open"}</button>
      </div>`
      )
      .join("");
    // Keep the open timeline fresh if the link still exists; otherwise close it.
    if (selectedPatientId && patients.some((p) => p.patient_id === selectedPatientId)) {
      await openPatient(selectedPatientId);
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

async function openPatient(id) {
  if (selectedPatientId !== id) obsSelectedTags.clear();
  selectedPatientId = id;
  document.getElementById("partner-detail").hidden = false;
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
        let band = "mid";
        if (pain <= 3) band = "low";
        else if (pain >= 7) band = "high";
        return `
      <li class="entry-card ${l.is_observation ? "obs" : ""}" data-pain-band="${band}">
        <div class="entry-top">
          <time class="entry-when">${escapeHtml(formatWhen(l.created_at))}</time>
          ${painBadge(pain)}
          ${l.is_observation ? '<span class="badge obs-badge">Observation</span>' : ""}
        </div>
        ${notes ? `<div class="entry-notes">${escapeHtml(notes)}</div>` : `<div class="entry-notes muted">No notes</div>`}
        ${l.tags ? renderTagBadges(l.tags) : ""}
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

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}

function escapeAttr(s) {
  return escapeHtml(s);
}
