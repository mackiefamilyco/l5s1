import { activateModal, prefersReducedMotion } from "./a11y.js";
import { api } from "./api.js";
import { appConfirm } from "./dialog.js";
import {
  catalogSignature,
  isValidPainSelection,
  localDatetimeToUTCISO,
  painAriaLabel,
  painBand,
  painLabel,
  painReadoutText,
  painWordLabel,
  pickMostRecentEntry,
  runExclusive,
  toLocalDatetimeMinute,
} from "./helpers.js";
import { createOfflineQueue } from "./offline-queue.js";
import {
  countSelected,
  headerText,
  isCollapsible,
  prependFavoritesGroup,
  startsExpanded,
} from "./tag-groups.js";
import { ensureTagCatalog, formatWhen, painBadge, parseTagKeys, renderTagBadges } from "./tags.js";

const selectedTags = new Set();
const editSelectedTags = new Set();
let currentUserId = null;
let onAuthRequiredCb = null;
let editingLogId = null;
let openSwipeEl = null;
let renderedSig = ""; // signature of the catalog currently drawn in #tag-picker
let loadSeq = 0;
let lastServerLogs = [];
let lastTagsData = null;
let favoriteEditMode = false;
const favSaving = new Set();
const saveState = { busy: false };
const editSaveState = { busy: false };
const deleting = new Set();
let releaseEditModal = null;
let mainPainPicker = null;
let editPainPicker = null;
let mainWhenPicker = null;
let editWhenPicker = null;
let offlineTriggersWired = false;

const offlineQueue = createOfflineQueue({
  isOnline: () => (typeof navigator === "undefined" ? true : navigator.onLine !== false),
});

export function setPatientCurrentUser(userId, opts = {}) {
  currentUserId = userId || null;
  if (typeof opts.onAuthRequired === "function") {
    onAuthRequiredCb = opts.onAuthRequired;
  }
  renderOfflineQueueUI();
  updateRepeatLastButton();
}

const SWIPE_THRESHOLD = 72;
const SWIPE_MAX = 96;

/**
 * Wire a pain tap-grid radiogroup container (buttons with data-pain="0".."10").
 * Supports pointer clicks and keyboard arrow/Home/End navigation, and exposes
 * plain-language meaning alongside the chosen number for all users and screen readers.
 */
export function createPainPicker(container, readout, wordLabelEl = null) {
  let selected = null;
  const wordEl = wordLabelEl || container?.querySelector(".pain-word-label") || null;

  if (container) {
    container.querySelectorAll("button[data-pain]").forEach((btn) => {
      const val = Number(btn.dataset.pain);
      const label = painAriaLabel(val);
      if (label) btn.setAttribute("aria-label", label);
    });
  }

  function render() {
    if (!container) return;
    container.querySelectorAll("button[data-pain]").forEach((btn) => {
      const val = Number(btn.dataset.pain);
      const isOn = selected !== null && val === selected;
      btn.setAttribute("aria-checked", isOn ? "true" : "false");
      btn.classList.toggle("selected", isOn);
    });
    const band = selected === null ? "none" : painBand(selected);
    if (readout) {
      readout.textContent = painReadoutText(selected);
      readout.dataset.level = band;
    }
    if (wordEl) {
      const words = painWordLabel(selected);
      wordEl.textContent = words || "Choose a level (1–10) or No pain";
      wordEl.dataset.level = band;
    }
  }

  function setValue(next) {
    if (next === null || next === undefined || next === "") {
      selected = null;
    } else {
      const n = Number(next);
      selected = isValidPainSelection(n) ? n : null;
    }
    render();
  }

  function getValue() {
    return selected;
  }

  if (container && !container.dataset.painWired) {
    container.dataset.painWired = "1";
    container.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-pain]");
      if (!btn || !container.contains(btn)) return;
      setValue(Number(btn.dataset.pain));
    });
    container.addEventListener("keydown", (e) => {
      const btn = e.target.closest("button[data-pain]");
      if (!btn || !container.contains(btn)) return;
      const buttons = [...container.querySelectorAll("button[data-pain]")];
      const idx = buttons.indexOf(btn);
      if (idx === -1) return;
      let nextIdx = -1;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") {
        nextIdx = (idx + 1) % buttons.length;
      } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        nextIdx = (idx - 1 + buttons.length) % buttons.length;
      } else if (e.key === "Home") {
        nextIdx = 0;
      } else if (e.key === "End") {
        nextIdx = buttons.length - 1;
      } else {
        return;
      }
      e.preventDefault();
      const target = buttons[nextIdx];
      target.focus();
      setValue(Number(target.dataset.pain));
    });
  }

  render();
  return { getValue, setValue };
}

/**
 * Wire a collapsible "When" datetime-local control for create or edit forms.
 * Keeps `created_at` omitted unless the user actively chooses a different time.
 */
export function createWhenPicker({
  toggleBtn,
  labelEl,
  panelEl,
  inputEl,
  resetBtn,
  mode = "create",
}) {
  let originalLocal = "";
  let originalISO = "";
  let dirty = false;

  function setExpanded(open) {
    if (toggleBtn) toggleBtn.setAttribute("aria-expanded", open ? "true" : "false");
    if (panelEl) panelEl.hidden = !open;
    if (open && inputEl) {
      inputEl.max = toLocalDatetimeMinute(new Date());
    }
  }

  function updateLabel() {
    if (!labelEl) return;
    if (mode === "create") {
      if (!dirty || !inputEl?.value) {
        labelEl.textContent = "When: Now";
        return;
      }
      const utc = localDatetimeToUTCISO(inputEl.value);
      labelEl.textContent = utc ? `When: ${formatWhen(utc)}` : "When: Now";
      return;
    }
    if (!dirty) {
      labelEl.textContent = originalISO ? `When: ${formatWhen(originalISO)}` : "When: Now";
      return;
    }
    const utc = localDatetimeToUTCISO(inputEl?.value || "");
    labelEl.textContent = utc ? `When: ${formatWhen(utc)}` : "When: Custom";
  }

  function reset() {
    dirty = false;
    if (inputEl) {
      inputEl.value = mode === "edit" ? originalLocal : "";
      inputEl.max = toLocalDatetimeMinute(new Date());
    }
    setExpanded(false);
    updateLabel();
  }

  function setOriginal(iso) {
    originalISO = iso || "";
    originalLocal = iso ? toLocalDatetimeMinute(iso) : "";
    dirty = false;
    if (inputEl) {
      inputEl.value = originalLocal;
      inputEl.max = toLocalDatetimeMinute(new Date());
    }
    setExpanded(false);
    updateLabel();
  }

  /** Returns RFC3339 UTC string if changed, null if untouched, or { invalid: true } if dirty & unparseable. */
  function getChangedUTC() {
    if (!dirty) return null;
    const raw = inputEl?.value || "";
    if (!raw) {
      return mode === "create" ? null : { invalid: true };
    }
    const utc = localDatetimeToUTCISO(raw);
    if (!utc) return { invalid: true };
    return utc;
  }

  if (toggleBtn && !toggleBtn.dataset.whenWired) {
    toggleBtn.dataset.whenWired = "1";
    toggleBtn.addEventListener("click", () => {
      const open = toggleBtn.getAttribute("aria-expanded") !== "true";
      setExpanded(open);
    });
  }
  if (inputEl && !inputEl.dataset.whenWired) {
    inputEl.dataset.whenWired = "1";
    const onInput = () => {
      if (mode === "create") {
        dirty = Boolean(inputEl.value);
      } else {
        dirty = inputEl.value !== originalLocal;
      }
      updateLabel();
    };
    inputEl.addEventListener("input", onInput);
    inputEl.addEventListener("change", onInput);
  }
  if (resetBtn && !resetBtn.dataset.whenWired) {
    resetBtn.dataset.whenWired = "1";
    resetBtn.addEventListener("click", () => {
      dirty = false;
      if (inputEl) inputEl.value = mode === "edit" ? originalLocal : "";
      updateLabel();
    });
  }

  updateLabel();
  return { reset, setOriginal, getChangedUTC, setExpanded };
}

export function initPatient() {
  mainPainPicker = createPainPicker(
    document.getElementById("pain-picker"),
    document.getElementById("pain-value")
  );
  mainWhenPicker = createWhenPicker({
    toggleBtn: document.getElementById("btn-log-when-toggle"),
    labelEl: document.getElementById("log-when-label"),
    panelEl: document.getElementById("log-when-panel"),
    inputEl: document.getElementById("log-created-at"),
    resetBtn: document.getElementById("btn-log-when-now"),
    mode: "create",
  });

  document.getElementById("tag-picker")?.addEventListener("click", (e) => {
    if (e.target.closest("[data-open-packs]")) {
      e.preventDefault();
      document.getElementById("user-chip")?.click();
      return;
    }
    if (toggleTagGroup(e.target)) return;
    const btn = e.target.closest("button[data-tag]");
    if (!btn) return;
    const tag = btn.dataset.tag;
    if (favoriteEditMode) {
      void toggleFavoriteTag(tag);
      return;
    }
    if (selectedTags.has(tag)) {
      selectedTags.delete(tag);
    } else {
      selectedTags.add(tag);
    }
    syncTagSelectionUI(document.getElementById("tag-picker"), selectedTags);
  });

  document.getElementById("btn-edit-favorites")?.addEventListener("click", () => {
    setFavoriteEditMode(!favoriteEditMode);
  });
  document.getElementById("btn-repeat-last")?.addEventListener("click", () => {
    void repeatLastEntry();
  });

  document.getElementById("btn-save-log")?.addEventListener("click", saveLog);
  document.getElementById("btn-sync-now")?.addEventListener("click", () => {
    void syncOfflineQueue({ manual: true });
  });
  document.getElementById("offline-failed-list")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-discard-key]");
    if (!btn || !currentUserId) return;
    offlineQueue.discardFailed(currentUserId, btn.dataset.discardKey);
    renderOfflineQueueUI();
  });
  wireOfflineFlushTriggers();
  renderOfflineQueueUI();
  wireLogListGestures();
  wireEditSheet();
}

function wireOfflineFlushTriggers() {
  if (offlineTriggersWired) return;
  offlineTriggersWired = true;
  window.addEventListener("online", () => {
    if (currentUserId) void syncOfflineQueue();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && currentUserId) {
      void syncOfflineQueue();
    }
  });
}

function renderOfflineQueueUI({ authPrompt = false } = {}) {
  const bar = document.getElementById("offline-sync-bar");
  const barText = document.getElementById("offline-sync-text");
  const failedBox = document.getElementById("offline-failed-box");
  const failedList = document.getElementById("offline-failed-list");

  const pending = currentUserId ? offlineQueue.listPending(currentUserId) : [];
  const failed = currentUserId ? offlineQueue.listFailed(currentUserId) : [];

  if (bar && barText) {
    if (!pending.length) {
      bar.hidden = true;
      barText.textContent = "";
    } else {
      bar.hidden = false;
      const noun = pending.length === 1 ? "entry" : "entries";
      barText.textContent = authPrompt
        ? `${pending.length} ${noun} waiting to sync — sign in required`
        : `${pending.length} ${noun} waiting to sync`;
    }
  }

  if (failedBox && failedList) {
    if (!failed.length) {
      failedBox.hidden = true;
      failedList.innerHTML = "";
    } else {
      failedBox.hidden = false;
      failedList.innerHTML = failed
        .map((item) => {
          const p = item.payload || {};
          const when = p.created_at ? formatWhen(p.created_at) : "";
          const badge = painLabel(p.pain_level);
          const snippet = (p.short_notes || "").trim();
          const summary = [when, badge, snippet].filter(Boolean).join(" · ");
          return `<li class="offline-failed-item">
            <div class="offline-failed-info">
              <div class="offline-failed-meta">${escapeHtml(summary || "Queued entry")}</div>
              <div class="offline-failed-err">${escapeHtml(item.error || "Could not sync")}</div>
            </div>
            <button type="button" class="ghost offline-discard-btn" data-discard-key="${escapeAttr(item.client_key)}" aria-label="Discard failed entry">Discard</button>
          </li>`;
        })
        .join("");
    }
  }
}

export async function syncOfflineQueue({ manual = false } = {}) {
  if (!currentUserId) {
    renderOfflineQueueUI();
    return { synced: 0, remaining: 0, authRequired: false };
  }
  const syncBtn = document.getElementById("btn-sync-now");
  const idleLabel = syncBtn ? syncBtn.textContent : "Sync now";
  if (syncBtn && manual) {
    syncBtn.disabled = true;
    syncBtn.textContent = "Syncing…";
  }
  try {
    const res = await offlineQueue.flush(currentUserId);
    renderOfflineQueueUI({ authPrompt: res.authRequired });
    const status = document.getElementById("log-status");
    if (res.authRequired) {
      if (status) {
        status.textContent = "Session expired — sign in to sync waiting entries.";
        status.classList.add("error");
      }
      if (typeof onAuthRequiredCb === "function") {
        onAuthRequiredCb("Your session expired. Sign in to sync waiting entries.");
      }
    } else if (res.synced > 0) {
      if (status) {
        const noun = res.synced === 1 ? "entry" : "entries";
        status.textContent = `Synced ${res.synced} queued ${noun}`;
        status.classList.remove("error");
      }
      await refreshLogs();
    } else if (manual && res.remaining > 0 && status) {
      status.textContent = "Still offline — entries remain queued.";
      status.classList.add("error");
    }
    return res;
  } finally {
    if (syncBtn && manual) {
      syncBtn.disabled = false;
      syncBtn.textContent = idleLabel;
    }
  }
}

/**
 * Load/refresh the Home tag picker WITHOUT touching the user's selection.
 * The picker is only re-rendered when the catalog changed; when it is, chips
 * are re-drawn with the current selection and each group keeps its open/closed
 * state. Selection is cleared only after a successful save or resetPatientForm().
 */
export async function loadTags() {
  const picker = document.getElementById("tag-picker");
  if (!picker) return;
  const seq = ++loadSeq;
  try {
    await ensureTagCatalog();
    const data = await api("/api/tags");
    if (seq !== loadSeq) return; // a newer refresh superseded this one
    lastTagsData = data;
    const sig = catalogSignature(data) + `|favEdit=${favoriteEditMode ? 1 : 0}`;
    if (sig === renderedSig && picker.querySelector(".tag-group, .tag-group-chips")) return;
    const openState = captureOpenGroups(picker);
    pruneSelection(data);
    picker.innerHTML = renderTagPickerHTML(data, {
      selected: selectedTags,
      openState,
      favEditMode: favoriteEditMode,
    });
    renderedSig = sig;
  } catch {
    if (seq !== loadSeq) return;
    if (!picker.querySelector("button[data-tag]")) {
      picker.innerHTML = `<span class="muted">Could not load tags</span>`;
      renderedSig = "";
    }
  }
}

function captureOpenGroups(picker) {
  const openState = new Map();
  picker?.querySelectorAll(".tag-group--collapsible").forEach((g) => {
    const t = g.querySelector(".tag-group-toggle");
    if (t) openState.set(g.dataset.pack, t.getAttribute("aria-expanded") === "true");
  });
  return openState;
}

function setFavoriteEditMode(on) {
  favoriteEditMode = Boolean(on);
  const btn = document.getElementById("btn-edit-favorites");
  const hint = document.getElementById("tag-fav-hint");
  if (btn) {
    btn.setAttribute("aria-pressed", favoriteEditMode ? "true" : "false");
    btn.classList.toggle("active", favoriteEditMode);
    btn.textContent = favoriteEditMode ? "Done" : "★ Favourites";
  }
  if (hint) hint.hidden = !favoriteEditMode;
  const picker = document.getElementById("tag-picker");
  if (picker && lastTagsData) {
    const openState = captureOpenGroups(picker);
    // When entering favourite-edit mode, expand all pack groups so any tag is easy to pin.
    if (favoriteEditMode) {
      for (const g of lastTagsData.groups || []) {
        if (isCollapsible(g.key)) openState.set(g.key, true);
      }
    }
    picker.innerHTML = renderTagPickerHTML(lastTagsData, {
      selected: selectedTags,
      openState,
      favEditMode: favoriteEditMode,
    });
    renderedSig = catalogSignature(lastTagsData) + `|favEdit=${favoriteEditMode ? 1 : 0}`;
  }
}

async function toggleFavoriteTag(key) {
  if (!key || favSaving.has(key)) return;
  favSaving.add(key);
  const status = document.getElementById("log-status");
  const currentFavs = Array.isArray(lastTagsData?.favorite_tags) ? lastTagsData.favorite_tags : [];
  const isFav = currentFavs.includes(key);
  try {
    const res = await api(`/api/tags/favorites/${encodeURIComponent(key)}`, {
      method: isFav ? "DELETE" : "POST",
    });
    const nextFavs = Array.isArray(res?.favorite_tags) ? res.favorite_tags : currentFavs;
    if (lastTagsData) {
      lastTagsData = { ...lastTagsData, favorite_tags: nextFavs };
      const picker = document.getElementById("tag-picker");
      if (picker) {
        const openState = captureOpenGroups(picker);
        picker.innerHTML = renderTagPickerHTML(lastTagsData, {
          selected: selectedTags,
          openState,
          favEditMode: favoriteEditMode,
        });
        renderedSig = catalogSignature(lastTagsData) + `|favEdit=${favoriteEditMode ? 1 : 0}`;
      }
    }
    if (status) {
      status.classList.remove("error");
      status.textContent = isFav ? "Removed from Favourites" : "Pinned to Favourites";
    }
  } catch (err) {
    if (status) {
      status.textContent = err?.message || "Could not update Favourites";
      status.classList.add("error");
    }
  } finally {
    favSaving.delete(key);
  }
}

function getMostRecentEntry() {
  const pending = currentUserId ? offlineQueue.listPending(currentUserId) : [];
  return pickMostRecentEntry(lastServerLogs, pending);
}

function updateRepeatLastButton() {
  const wrap = document.getElementById("repeat-last-wrap");
  const btn = document.getElementById("btn-repeat-last");
  const hasEntry = Boolean(getMostRecentEntry());
  if (wrap) wrap.hidden = !hasEntry;
  if (btn) btn.disabled = !hasEntry;
}

async function repeatLastEntry() {
  const status = document.getElementById("log-status");
  let entry = getMostRecentEntry();
  if (!entry) {
    try {
      const data = await api("/api/logs?limit=20");
      lastServerLogs = data.logs || [];
      entry = getMostRecentEntry();
      updateRepeatLastButton();
    } catch {
      if (status) {
        status.textContent = "Could not load your last entry right now.";
        status.classList.add("error");
      }
      return;
    }
  }
  if (!entry) {
    if (status) {
      status.textContent = "No earlier entry to repeat yet.";
      status.classList.remove("error");
    }
    return;
  }

  // Exit favourite-edit mode if active so the user clearly sees selected tags.
  if (favoriteEditMode) setFavoriteEditMode(false);

  // Pre-fill pain level, notes, and tags — never overwrite backdating ("When") and never auto-save.
  mainPainPicker?.setValue(entry.pain_level);
  const notesEl = document.getElementById("log-notes");
  if (notesEl) notesEl.value = entry.short_notes || "";

  selectedTags.clear();
  const picker = document.getElementById("tag-picker");
  const availableKeys = new Set();
  picker?.querySelectorAll("button[data-tag]").forEach((b) => {
    if (b.dataset.tag) availableKeys.add(b.dataset.tag);
  });
  for (const key of parseTagKeys(entry.tags)) {
    if (!availableKeys.size || availableKeys.has(key)) {
      selectedTags.add(key);
    }
  }
  if (picker) {
    syncTagSelectionUI(picker, selectedTags, { expandSelected: true });
  }

  if (status) {
    status.classList.remove("error");
    status.textContent = "Filled from your last entry — adjust anything you like, then tap Save entry.";
  }
}

/** Drop selected keys that are no longer offered (e.g. a pack was switched off). */
function pruneSelection(data) {
  const known = new Set();
  for (const g of data.groups || []) for (const t of g.tags || []) known.add(t.key);
  for (const t of data.tags || []) known.add(t.key);
  if (!known.size) return;
  for (const k of [...selectedTags]) if (!known.has(k)) selectedTags.delete(k);
}

/** Explicit reset (sign-out): forget the in-progress entry. */
export function resetPatientForm() {
  selectedTags.clear();
  lastServerLogs = [];
  lastTagsData = null;
  if (favoriteEditMode) {
    favoriteEditMode = false;
    const favBtn = document.getElementById("btn-edit-favorites");
    const favHint = document.getElementById("tag-fav-hint");
    if (favBtn) {
      favBtn.setAttribute("aria-pressed", "false");
      favBtn.classList.remove("active");
      favBtn.textContent = "★ Favourites";
    }
    if (favHint) favHint.hidden = true;
  }
  mainPainPicker?.setValue(null);
  mainWhenPicker?.reset();
  renderedSig = "";
  loadSeq++;
  const picker = document.getElementById("tag-picker");
  if (picker) picker.innerHTML = "";
  const notes = document.getElementById("log-notes");
  if (notes) notes.value = "";
  renderOfflineQueueUI();
  updateRepeatLastButton();
}

/**
 * Render pack-grouped tag chips (+ empty-state when only General is on).
 * @param {{ tags?: any[], groups?: any[], only_general?: boolean }} data
 * @param {{ selected?: Set<string>, extraKeys?: string[] }} opts
 */
let pickerSeq = 0;

function renderTagPickerHTML(data, opts = {}) {
  pickerSeq++;
  const selected = opts.selected || new Set();
  const favEditMode = Boolean(opts.favEditMode);
  const favoriteKeys = Array.isArray(data.favorite_tags) ? data.favorite_tags : [];
  const favoriteSet = new Set(favoriteKeys);
  const rawGroups = Array.isArray(data.groups) ? data.groups : null;
  const flat = data.tags || [];
  const groups = rawGroups ? prependFavoritesGroup(rawGroups, flat, favoriteKeys) : null;
  const extraKeys = opts.extraKeys || [];

  let html = "";
  if (data.only_general) {
    html += `<p class="tag-pack-hint">Only the general tags (left/right) are on.
      <button type="button" class="linkish" data-open-packs>Enable condition packs in Profile</button>
      to show stenosis, UC, heart, sleep, and more.</p>`;
  }

  if (groups && groups.length) {
    html += groups
      .map((g) => {
        const isFavGroup = g.key === "favorites";
        const chips = (g.tags || [])
          .map((t) =>
            tagChipButton(t.key, t.label || t.key, selected.has(t.key), {
              isFavorite: favoriteSet.has(t.key),
              favEditMode,
              inFavGroup: isFavGroup,
            })
          )
          .join("");
        if (!chips) return "";
        const label = g.label || g.key;
        if (!isCollapsible(g.key)) {
          return `<div class="tag-group${isFavGroup ? " tag-group--favorites" : ""}" data-pack="${escapeAttr(g.key)}">
          <div class="tag-group-label">${isFavGroup ? "★ " : ""}${escapeHtml(label)}</div>
          <div class="tag-group-chips tags">${chips}</div>
        </div>`;
        }
        const open = opts.openState?.has(g.key) ? opts.openState.get(g.key) : startsExpanded(g.tags, selected);
        const count = countSelected(g.tags, selected);
        const cid = `tg-${pickerSeq}-${escapeAttr(g.key)}`;
        return `<div class="tag-group tag-group--collapsible" data-pack="${escapeAttr(g.key)}">
          <button type="button" class="tag-group-toggle" aria-expanded="${open}" aria-controls="${cid}" data-label="${escapeAttr(label)}">
            <span class="tag-group-toggle-text">${escapeHtml(headerText(label, count))}</span>
            <svg class="tag-group-chevron" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" focusable="false"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          </button>
          <div class="tag-group-chips tags" id="${cid}"${open ? "" : " hidden"}>${chips}</div>
        </div>`;
      })
      .join("");
  } else if (flat.length) {
    html += `<div class="tag-group-chips tags">${flat
      .map((t) =>
        tagChipButton(t.key, t.label || t.key, selected.has(t.key), {
          isFavorite: favoriteSet.has(t.key),
          favEditMode,
        })
      )
      .join("")}</div>`;
  }

  // Keys already on an entry but not in enabled packs (edit sheet)
  const known = new Set();
  if (groups) {
    for (const g of groups) for (const t of g.tags || []) known.add(t.key);
  } else {
    for (const t of flat) known.add(t.key);
  }
  const orphans = extraKeys.filter((k) => k && !known.has(k));
  if (orphans.length) {
    html += `<div class="tag-group" data-pack="on-entry">
      <div class="tag-group-label">On this entry</div>
      <div class="tag-group-chips tags">${orphans
        .map((k) => tagChipButton(k, k, selected.has(k)))
        .join("")}</div>
    </div>`;
  }

  if (!html || (!flat.length && !(groups && groups.length) && !orphans.length)) {
    return `<span class="muted">No tags configured. Ask an admin to add some, or enable packs in Profile.</span>`;
  }
  return html;
}

/**
 * Sync selected visual + aria-pressed state across EVERY chip in `picker`
 * (so a tag shown in both Favourites and its pack stays in sync) and update
 * all collapsible group counters.
 */
function syncTagSelectionUI(picker, selected, { expandSelected = false } = {}) {
  if (!picker) return;
  picker.querySelectorAll("button[data-tag]").forEach((btn) => {
    const on = selected.has(btn.dataset.tag);
    btn.classList.toggle("selected", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
  });
  picker.querySelectorAll(".tag-group--collapsible").forEach((group) => {
    updateGroupCount(group, selected);
    if (expandSelected) {
      const hasSel = [...group.querySelectorAll("button[data-tag]")].some((b) =>
        selected.has(b.dataset.tag)
      );
      if (hasSel) {
        const head = group.querySelector(".tag-group-toggle");
        const chips = group.querySelector(".tag-group-chips");
        if (head) head.setAttribute("aria-expanded", "true");
        if (chips) chips.hidden = false;
      }
    }
  });
}

/** Expand/collapse a group when its header is clicked. Returns true if handled. */
function toggleTagGroup(target) {
  const head = target.closest?.(".tag-group-toggle");
  if (!head) return false;
  const open = head.getAttribute("aria-expanded") !== "true";
  head.setAttribute("aria-expanded", String(open));
  const chips = head.parentElement?.querySelector(".tag-group-chips");
  if (chips) chips.hidden = !open;
  return true;
}

/** Refresh the "Label · N" count in a collapsible group's header. */
function updateGroupCount(group, selected) {
  const head = group?.querySelector(".tag-group-toggle");
  if (!head) return;
  const keys = [...group.querySelectorAll("button[data-tag]")].map((b) => ({ key: b.dataset.tag }));
  head.querySelector(".tag-group-toggle-text").textContent = headerText(
    head.dataset.label,
    countSelected(keys, selected),
  );
}

function tagChipButton(key, label, isSelected, opts = {}) {
  const isFav = Boolean(opts.isFavorite);
  const favEditMode = Boolean(opts.favEditMode);
  const inFavGroup = Boolean(opts.inFavGroup);
  if (favEditMode) {
    const cls = isFav ? ' class="tag-chip-fav-edit is-fav"' : ' class="tag-chip-fav-edit"';
    const pressed = isFav ? "true" : "false";
    const star = isFav ? "★" : "☆";
    const actionLabel = isFav ? `Unpin ${label} from Favourites` : `Pin ${label} to Favourites`;
    return `<button type="button"${cls} aria-pressed="${pressed}" aria-label="${escapeAttr(actionLabel)}" data-tag="${escapeAttr(key)}"><span class="tag-star-icon" aria-hidden="true">${star}</span> ${escapeHtml(label)}</button>`;
  }
  const classes = [];
  if (isSelected) classes.push("selected");
  if (isFav && !inFavGroup) classes.push("is-fav-tag");
  const cls = classes.length ? ` class="${classes.join(" ")}"` : "";
  const pressed = isSelected ? "true" : "false";
  const starMark = isFav && !inFavGroup ? `<span class="tag-star-mark" aria-hidden="true">★</span> ` : "";
  return `<button type="button"${cls} aria-pressed="${pressed}" data-tag="${escapeAttr(key)}">${starMark}${escapeHtml(label)}</button>`;
}

function clearEntryDraft() {
  mainPainPicker?.setValue(null);
  mainWhenPicker?.reset();
  const notes = document.getElementById("log-notes");
  if (notes) notes.value = "";
  selectedTags.clear();
  document.querySelectorAll("#tag-picker button.selected").forEach((b) => {
    b.classList.remove("selected");
    b.setAttribute("aria-pressed", "false");
  });
  document.querySelectorAll("#tag-picker .tag-group--collapsible").forEach((g) => updateGroupCount(g, selectedTags));
}

async function saveLog() {
  const btn = document.getElementById("btn-save-log");
  const status = document.getElementById("log-status");
  const painLevel = mainPainPicker ? mainPainPicker.getValue() : null;
  if (!isValidPainSelection(painLevel)) {
    status.textContent = "Choose a pain level (1–10) or \"No pain / not about pain\" first.";
    status.classList.add("error");
    return;
  }
  const changedWhen = mainWhenPicker ? mainWhenPicker.getChangedUTC() : null;
  if (changedWhen && typeof changedWhen === "object" && changedWhen.invalid) {
    status.textContent = "Enter a valid date and time, or tap \"Use now\".";
    status.classList.add("error");
    return;
  }
  await runExclusive(saveState, async () => {
    const idleLabel = btn ? btn.textContent : "";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Saving…";
    }
    status.textContent = "Saving…";
    status.classList.remove("error");
    try {
      const res = await offlineQueue.submitOrQueue({
        userId: currentUserId,
        painLevel,
        shortNotes: document.getElementById("log-notes").value,
        tags: [...selectedTags].join(","),
        createdAt: typeof changedWhen === "string" && changedWhen ? changedWhen : undefined,
      });
      if (res.outcome === "saved") {
        status.textContent = "Saved";
        clearEntryDraft();
        await refreshLogs();
      } else if (res.outcome === "queued") {
        status.textContent = "Saved offline — waiting to sync";
        clearEntryDraft();
        renderOfflineQueueUI();
        updateRepeatLastButton();
      } else {
        status.textContent = res.error || "Could not save";
        status.classList.add("error");
      }
    } catch (err) {
      status.textContent = err.message || "Could not save";
      status.classList.add("error");
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = idleLabel;
      }
    }
  });
}

export async function refreshLogs() {
  const list = document.getElementById("log-list");
  if (!list) return;
  closeOpenSwipe();
  await ensureTagCatalog();
  try {
    const data = await api("/api/logs?limit=30");
    const logs = data.logs || [];
    lastServerLogs = logs;
    updateRepeatLastButton();
    if (!logs.length) {
      list.innerHTML = `<li class="empty-state empty-state--plain">No entries yet — save your first check-in above.</li>`;
      return;
    }
    list.innerHTML = logs.map((l) => renderEntryCard(l)).join("");
  } catch {
    updateRepeatLastButton();
    list.innerHTML = `<li class="empty-state empty-state--plain">Could not load entries</li>`;
  }
}

export function renderEntryCard(l) {
  const pain = Number(l.pain_level) || 0;
  const band = painBand(pain);
  const notes = (l.short_notes || "").trim();
  const id = l.id;
  const swipable = !l.is_observation;

  const when = formatWhen(l.created_at);
  const cardInner = `
      <div class="entry-top">
        <time class="entry-when">${escapeHtml(when)}</time>
        ${painBadge(pain)}
        ${l.is_observation ? '<span class="badge obs-badge">Observation</span>' : ""}
      </div>
      ${notes ? `<div class="entry-notes">${escapeHtml(notes)}</div>` : `<div class="entry-notes muted">No notes</div>`}
      ${l.tags ? renderTagBadges(l.tags) : ""}`;

  const actions = `
      <div class="entry-actions">
        <button type="button" class="entry-act" data-act="edit" aria-label="Edit entry from ${escapeAttr(when)}">Edit</button>
        <button type="button" class="entry-act entry-act--danger" data-act="delete" aria-label="Delete entry from ${escapeAttr(when)}">Delete</button>
      </div>`;

  if (!swipable) {
    return `
    <li class="entry-card obs" data-pain-band="${band}" data-id="${id}">
      ${cardInner}
    </li>`;
  }

  // Encode log payload for edit without re-fetch
  const payload = escapeAttr(
    JSON.stringify({
      id,
      pain_level: pain,
      short_notes: l.short_notes || "",
      tags: l.tags || "",
      created_at: l.created_at || "",
    })
  );

  return `
    <li class="entry-swipe" data-id="${id}" data-log="${payload}">
      <div class="entry-swipe-rail entry-swipe-rail--edit" aria-hidden="true">
        <span class="swipe-action-label">Edit</span>
      </div>
      <div class="entry-swipe-rail entry-swipe-rail--delete" aria-hidden="true">
        <span class="swipe-action-label">Delete</span>
      </div>
      <div class="entry-card entry-swipe-front" data-pain-band="${band}">
        ${cardInner}
        ${actions}
      </div>
    </li>`;
}

/* ——— Swipe gestures ——— */

function wireLogListGestures() {
  const list = document.getElementById("log-list");
  if (!list || list.dataset.swipeWired) return;
  list.dataset.swipeWired = "1";

  list.addEventListener("click", onListClick);

  let startX = 0;
  let startY = 0;
  let active = null;
  let startTx = 0;
  let tracking = false;
  let axis = null; // 'x' | 'y'

  const onStart = (x, y, target) => {
    if (target.closest("[data-act]")) return; // buttons are plain clicks, not swipes
    const row = target.closest(".entry-swipe");
    if (!row) return;
    if (openSwipeEl && openSwipeEl !== row) closeOpenSwipe();
    active = row;
    startX = x;
    startY = y;
    startTx = getTranslateX(row);
    tracking = true;
    axis = null;
    row.classList.add("is-dragging");
  };

  const onMove = (x, y, e) => {
    if (!tracking || !active) return;
    const dx = x - startX;
    const dy = y - startY;
    if (!axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      if (axis === "y") {
        tracking = false;
        active.classList.remove("is-dragging");
        active = null;
        return;
      }
    }
    if (axis !== "x") return;
    e.preventDefault?.();
    let next = startTx + dx;
    next = Math.max(-SWIPE_MAX, Math.min(SWIPE_MAX, next));
    setTranslateX(active, next, false);
  };

  const onEnd = () => {
    if (!active) {
      tracking = false;
      return;
    }
    const row = active;
    row.classList.remove("is-dragging");
    const tx = getTranslateX(row);
    tracking = false;
    active = null;
    axis = null;

    if (tx <= -SWIPE_THRESHOLD) {
      // Swipe left → reveal delete, then confirm
      setTranslateX(row, -SWIPE_MAX, true);
      openSwipeEl = row;
      void confirmDelete(row);
    } else if (tx >= SWIPE_THRESHOLD) {
      // Swipe right → edit
      setTranslateX(row, SWIPE_MAX, true);
      openSwipeEl = row;
      openEditFromRow(row);
      // snap closed after opening sheet
      setTimeout(() => closeOpenSwipe(), 180);
    } else {
      setTranslateX(row, 0, true);
      if (openSwipeEl === row) openSwipeEl = null;
    }
  };

  list.addEventListener(
    "touchstart",
    (e) => {
      const t = e.touches[0];
      if (!t) return;
      onStart(t.clientX, t.clientY, e.target);
    },
    { passive: true }
  );
  list.addEventListener(
    "touchmove",
    (e) => {
      const t = e.touches[0];
      if (!t) return;
      onMove(t.clientX, t.clientY, e);
    },
    { passive: false }
  );
  list.addEventListener("touchend", onEnd);
  list.addEventListener("touchcancel", onEnd);

  // Pointer (desktop trackpad / mouse drag)
  list.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (e.target.closest("[data-act]")) return;
    const row = e.target.closest(".entry-swipe");
    if (!row) return;
    onStart(e.clientX, e.clientY, e.target);
    row.setPointerCapture?.(e.pointerId);
  });
  list.addEventListener("pointermove", (e) => {
    if (!tracking) return;
    onMove(e.clientX, e.clientY, e);
  });
  list.addEventListener("pointerup", onEnd);
  list.addEventListener("pointercancel", onEnd);
}

function onListClick(e) {
  const btn = e.target.closest("button[data-act]");
  if (!btn) return;
  const row = btn.closest(".entry-swipe");
  if (!row) return;
  if (btn.dataset.act === "edit") openEditFromRow(row);
  else if (btn.dataset.act === "delete") void confirmDelete(row);
}

function getTranslateX(row) {
  const front = row.querySelector(".entry-swipe-front");
  if (!front) return 0;
  const m = /translate3d\(([-\d.]+)px/.exec(front.style.transform || "");
  return m ? Number(m[1]) : 0;
}

function setTranslateX(row, x, animate) {
  const front = row.querySelector(".entry-swipe-front");
  if (!front) return;
  const shouldAnimate = animate && !prefersReducedMotion();
  front.style.transition = shouldAnimate ? "transform 0.2s ease" : "none";
  front.style.transform = `translate3d(${x}px,0,0)`;
  row.classList.toggle("is-open-delete", x < -20);
  row.classList.toggle("is-open-edit", x > 20);
}

function closeOpenSwipe() {
  if (!openSwipeEl) return;
  setTranslateX(openSwipeEl, 0, true);
  openSwipeEl = null;
}

async function confirmDelete(row) {
  const id = row.dataset.id;
  if (deleting.has(id)) return; // one confirmation / request per entry at a time
  deleting.add(id);
  try {
    await doConfirmDelete(row, id);
  } finally {
    deleting.delete(id);
  }
}

async function doConfirmDelete(row, id) {
  // Every delete path (button or swipe) must pass through this dialog.
  const ok = await appConfirm({
    title: "Delete entry?",
    message: "This check-in will be removed from your history. This cannot be undone.",
    confirmLabel: "Delete",
    variant: "danger",
  });
  if (!ok) {
    closeOpenSwipe();
    return;
  }
  try {
    await api(`/api/logs/${encodeURIComponent(id)}`, { method: "DELETE" });
    lastServerLogs = lastServerLogs.filter((l) => String(l.id) !== String(id));
    updateRepeatLastButton();
    row.classList.add("entry-swipe-removing");
    setTimeout(() => {
      row.remove();
      const list = document.getElementById("log-list");
      if (list && !list.querySelector(".entry-swipe, .entry-card")) {
        list.innerHTML = `<li class="empty-state empty-state--plain">No entries yet — save your first check-in above.</li>`;
      }
    }, 200);
    openSwipeEl = null;
  } catch (err) {
    closeOpenSwipe();
    const st = document.getElementById("log-status");
    if (st) {
      st.textContent = err.message || "Delete failed";
      st.classList.add("error");
    }
  }
}

/* ——— Edit sheet ——— */

function wireEditSheet() {
  const sheet = document.getElementById("entry-edit-sheet");
  if (!sheet || sheet.dataset.wired) return;
  sheet.dataset.wired = "1";

  editPainPicker = createPainPicker(
    document.getElementById("edit-pain-picker"),
    document.getElementById("edit-pain-value")
  );
  editWhenPicker = createWhenPicker({
    toggleBtn: document.getElementById("btn-edit-when-toggle"),
    labelEl: document.getElementById("edit-when-label"),
    panelEl: document.getElementById("edit-when-panel"),
    inputEl: document.getElementById("edit-created-at"),
    resetBtn: document.getElementById("btn-edit-when-reset"),
    mode: "edit",
  });

  document.getElementById("edit-tag-picker")?.addEventListener("click", (e) => {
    if (toggleTagGroup(e.target)) return;
    const btn = e.target.closest("button[data-tag]");
    if (!btn) return;
    const tag = btn.dataset.tag;
    if (editSelectedTags.has(tag)) {
      editSelectedTags.delete(tag);
    } else {
      editSelectedTags.add(tag);
    }
    syncTagSelectionUI(document.getElementById("edit-tag-picker"), editSelectedTags);
  });

  sheet.querySelectorAll("[data-edit-dismiss]").forEach((el) => {
    el.addEventListener("click", closeEditSheet);
  });
  document.getElementById("btn-entry-edit-save")?.addEventListener("click", saveEditSheet);
}

function openEditFromRow(row) {
  let data;
  try {
    data = JSON.parse(row.dataset.log || "{}");
  } catch {
    return;
  }
  openEditSheet(data);
}

async function openEditSheet(log) {
  editingLogId = log.id;
  editSelectedTags.clear();
  const when = document.getElementById("entry-edit-when");
  if (when) when.textContent = log.created_at ? formatWhen(log.created_at) : "";

  const initialPain = log.pain_level != null ? Number(log.pain_level) : null;
  editPainPicker?.setValue(initialPain);
  editWhenPicker?.setOriginal(log.created_at || "");
  const notes = document.getElementById("edit-log-notes");
  if (notes) notes.value = log.short_notes || "";

  const keys = String(log.tags || "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  keys.forEach((k) => editSelectedTags.add(k));

  await fillEditTagPicker();
  const st = document.getElementById("entry-edit-status");
  if (st) {
    st.textContent = "";
    st.classList.remove("error");
  }
  const sheet = document.getElementById("entry-edit-sheet");
  if (sheet) {
    sheet.hidden = false;
    document.body.classList.add("dialog-open");
    releaseEditModal?.({ restoreFocus: false });
    const panel = sheet.querySelector(".entry-edit-panel") || sheet;
    const initialPainBtn =
      panel.querySelector('#edit-pain-picker button[aria-checked="true"]') ||
      panel.querySelector("#edit-pain-picker button[data-pain]") ||
      notes;
    releaseEditModal = activateModal(panel, {
      onEscape: closeEditSheet,
      initialFocus: initialPainBtn,
    });
  }
}

async function fillEditTagPicker() {
  const picker = document.getElementById("edit-tag-picker");
  if (!picker) return;
  try {
    await ensureTagCatalog();
    const data = await api("/api/tags");
    const extra = [...editSelectedTags];
    picker.innerHTML = renderTagPickerHTML(data, {
      selected: editSelectedTags,
      extraKeys: extra,
    });
  } catch {
    picker.innerHTML = `<span class="muted">Could not load tags</span>`;
  }
}

function closeEditSheet() {
  const sheet = document.getElementById("entry-edit-sheet");
  if (sheet) sheet.hidden = true;
  document.body.classList.remove("dialog-open");
  const release = releaseEditModal;
  releaseEditModal = null;
  release?.({ restoreFocus: true });
  editingLogId = null;
  closeOpenSwipe();
}

function saveEditSheet() {
  return runExclusive(editSaveState, doSaveEditSheet);
}

async function doSaveEditSheet() {
  if (!editingLogId) return;
  const st = document.getElementById("entry-edit-status");
  const btn = document.getElementById("btn-entry-edit-save");
  const painLevel = editPainPicker ? editPainPicker.getValue() : null;
  if (!isValidPainSelection(painLevel)) {
    if (st) {
      st.textContent = "Choose a pain level (1–10) or \"No pain / not about pain\" first.";
      st.classList.add("error");
    }
    return;
  }
  const changedWhen = editWhenPicker ? editWhenPicker.getChangedUTC() : null;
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
      pain_level: painLevel,
      short_notes: document.getElementById("edit-log-notes")?.value || "",
      tags: [...editSelectedTags].join(","),
    };
    if (typeof changedWhen === "string" && changedWhen) {
      body.created_at = changedWhen;
    }
    await api(`/api/logs/${encodeURIComponent(editingLogId)}`, {
      method: "PATCH",
      body,
    });
    closeEditSheet();
    await refreshLogs();
    const logSt = document.getElementById("log-status");
    if (logSt) {
      logSt.textContent = "Entry updated";
      logSt.classList.remove("error");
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
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;");
}
