import { bindTablistKeyboard } from "./a11y.js";
import { api } from "./api.js";
import { appConfirm, appPrompt, appSelect } from "./dialog.js";
import {
  buildSystemTagPackMap,
  describeRoleChange,
  packLabelForTag,
  runExclusive,
} from "./helpers.js";
import { invalidateTagCatalog } from "./tags.js";

let packsCache = [];
let systemPackMap = new Map();
const configState = { busy: false };

export function initAdmin() {
  const tablist = document.querySelector(".admin-tabs");
  document.querySelectorAll(".admin-tab").forEach((t) => {
    t.addEventListener("click", () => setAdminTab(t.dataset.adminTab));
  });
  bindTablistKeyboard(tablist, (tab) => setAdminTab(tab.dataset.adminTab));
  document.getElementById("btn-allow-signups")?.addEventListener("click", toggleAllowSignups);
  document.getElementById("btn-admin-backup")?.addEventListener("click", downloadBackup);
  document.getElementById("btn-create-invite")?.addEventListener("click", createInvite);
  document.getElementById("btn-create-tag")?.addEventListener("click", createTag);
  document.getElementById("btn-tags-recommended")?.addEventListener("click", applyRecommendedTagOrder);
  document.getElementById("admin-users-list")?.addEventListener("click", onUsersClick);
  document.getElementById("admin-users-list")?.addEventListener("change", onUsersChange);
  document.getElementById("admin-invites-list")?.addEventListener("click", onInvitesClick);
  document.getElementById("admin-tags-list")?.addEventListener("click", onTagsClick);
  document.getElementById("admin-tags-list")?.addEventListener("change", onTagsChange);
}

function setAllowSignupsUI(enabled) {
  const btn = document.getElementById("btn-allow-signups");
  const label = document.getElementById("allow-signups-state");
  const on = Boolean(enabled);
  if (btn) {
    btn.setAttribute("aria-checked", on ? "true" : "false");
    btn.classList.toggle("is-on", on);
  }
  if (label) {
    label.textContent = on ? "On" : "Off";
  }
}

async function loadConfig() {
  const st = document.getElementById("admin-config-status");
  try {
    // Only inspect the boolean allow_signups flag; never render secret config values.
    const data = await api("/api/admin/config");
    setAllowSignupsUI(Boolean(data?.allow_signups));
    if (st) {
      st.textContent = "";
      st.classList.remove("error");
    }
  } catch (err) {
    if (st) {
      st.textContent = err.message || "Could not load instance settings";
      st.classList.add("error");
    }
  }
}

async function toggleAllowSignups() {
  const btn = document.getElementById("btn-allow-signups");
  const st = document.getElementById("admin-config-status");
  if (!btn) return;
  await runExclusive(configState, async () => {
    const prev = btn.getAttribute("aria-checked") === "true";
    const next = !prev;
    btn.disabled = true;
    setAllowSignupsUI(next);
    if (st) {
      st.textContent = "Saving…";
      st.classList.remove("error");
    }
    try {
      const data = await api("/api/admin/config", {
        method: "PUT",
        body: { ALLOW_SIGNUPS: next },
      });
      const actual = Boolean(data?.allow_signups);
      setAllowSignupsUI(actual);
      if (st) {
        st.textContent = actual
          ? "ALLOW_SIGNUPS is ON — turn it back off once the account has a passkey."
          : "ALLOW_SIGNUPS is OFF.";
      }
    } catch (err) {
      setAllowSignupsUI(prev);
      if (st) {
        st.textContent = err.message || "Could not update ALLOW_SIGNUPS";
        st.classList.add("error");
      }
    } finally {
      btn.disabled = false;
    }
  });
}

const backupState = { busy: false };

async function downloadBackup() {
  const btn = document.getElementById("btn-admin-backup");
  const st = document.getElementById("admin-backup-status");
  await runExclusive(backupState, async () => {
    if (btn) btn.disabled = true;
    if (st) {
      st.textContent = "Preparing backup…";
      st.classList.remove("error");
    }
    try {
      const res = await fetch("/api/admin/backup", { credentials: "include" });
      if (!res.ok) {
        let msg = res.statusText || "Backup failed";
        try {
          const j = await res.json();
          if (j && j.error) msg = j.error;
        } catch {
          /* non-JSON error body */
        }
        throw new Error(msg);
      }
      const blob = await res.blob();
      const m = /filename="?([^";]+)"?/i.exec(res.headers.get("Content-Disposition") || "");
      const name = m ? m[1] : `l5s1-backup-${new Date().toISOString().slice(0, 10)}.db`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      if (st) st.textContent = `Saved ${name} (${Math.round(blob.size / 1024)} KB). Keep it somewhere secure.`;
    } catch (err) {
      if (st) {
        st.textContent = `Backup failed: ${err.message || err}`;
        st.classList.add("error");
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  });
}

export async function refreshAdmin() {
  await Promise.all([loadConfig(), loadUsers(), loadInvites(), loadTagsAdmin()]);
}

function setAdminTab(which) {
  document.querySelectorAll(".admin-tab").forEach((t) => {
    const on = t.dataset.adminTab === which;
    t.classList.toggle("active", on);
    t.setAttribute("aria-selected", on ? "true" : "false");
    t.setAttribute("tabindex", on ? "0" : "-1");
  });
  document.getElementById("admin-panel-users").hidden = which !== "users";
  document.getElementById("admin-panel-invites").hidden = which !== "invites";
  document.getElementById("admin-panel-tags").hidden = which !== "tags";
}

async function loadUsers() {
  const box = document.getElementById("admin-users-list");
  const st = document.getElementById("admin-users-status");
  if (!box) return;
  try {
    const data = await api("/api/admin/users");
    const users = data.users || [];
    if (!users.length) {
      box.innerHTML = `<p class="empty-state">No users</p>`;
      return;
    }
    box.innerHTML = users
      .map((u) => {
        const lockLabel = u.is_active ? "Lock account" : "Unlock account";
        const status = u.is_active
          ? `<span class="badge-ok">Active</span>`
          : `<span class="badge-locked">Locked</span>`;
        const roleBadge =
          u.role === "admin"
            ? `<span class="badge-ok">admin</span>`
            : u.role === "partner"
              ? `<span class="badge role-partner">partner</span>`
              : `<span class="badge role-patient">patient</span>`;
        const roleSelect = `
          <label class="admin-role-field">
            <span>Role</span>
            <select class="admin-role-select" data-action="change-role" aria-label="Role for @${esc(u.username || u.display_name || "user")}">
              <option value="patient"${u.role === "patient" ? " selected" : ""}>Patient</option>
              <option value="partner"${u.role === "partner" ? " selected" : ""}>Partner</option>
              <option value="admin"${u.role === "admin" ? " selected" : ""}>Admin</option>
            </select>
          </label>`;
        const devices = u.devices || [];
        const deviceList =
          devices.length === 0
            ? `<p class="muted empty-inline">No passkeys registered.</p>`
            : `<ul class="admin-device-list">${devices
                .map((d) => {
                  const when = d.created_at ? new Date(d.created_at).toLocaleString() : "—";
                  const uses = Number(d.use_count ?? d.sign_count ?? 0);
                  const last = d.last_used_at ? new Date(d.last_used_at).toLocaleString() : "never";
                  return `<li class="admin-device-row" data-cred-id="${esc(d.id)}">
                    <div class="admin-device-main">
                      <strong>${esc(d.device_type || "Device")}</strong>
                      <span class="meta">added ${esc(when)} · used ${uses}× · last ${esc(last)}</span>
                    </div>
                    <button type="button" class="ghost" data-action="revoke-passkey" data-cred-id="${esc(d.id)}" data-device-name="${esc(d.device_type || "Device")}">Revoke</button>
                  </li>`;
                })
                .join("")}</ul>`;
        return `
        <div class="admin-card" data-user-id="${esc(u.id)}" data-role="${esc(u.role)}" data-email="${esc(u.email || "")}" data-username="${esc(u.username || "")}">
          <h4>${esc(u.display_name || u.username)} ${status} ${roleBadge}</h4>
          <div class="meta">@${esc(u.username)} · ${esc(u.email || "no email")} · ${u.device_count} passkey(s)</div>
          <div class="actions">
            ${roleSelect}
            <button type="button" class="secondary" data-action="edit-email">Edit email</button>
            <button type="button" class="secondary" data-action="toggle-lock">${lockLabel}</button>
            <button type="button" class="ghost" data-action="force-rereg">Wipe all passkeys</button>
          </div>
          <div class="admin-devices">
            <div class="section-title"><h3>Passkeys</h3></div>
            ${deviceList}
          </div>
        </div>`;
      })
      .join("");
    if (st) {
      st.textContent = "";
      st.classList.remove("error");
    }
  } catch (err) {
    if (st) {
      st.textContent = err.message || "Failed to load users";
      st.classList.add("error");
    }
  }
}

async function onUsersClick(e) {
  const btn = e.target.closest("button[data-action]");
  const card = e.target.closest(".admin-card");
  if (!btn || !card) return;
  const id = card.dataset.userId;
  const who = card.querySelector("h4")?.textContent?.replace(/\s+/g, " ").trim() || "this user";
  const st = document.getElementById("admin-users-status");
  st?.classList.remove("error");
  const action = btn.dataset.action;

  // Per-passkey revoke (does not use PatchUser)
  if (action === "revoke-passkey") {
    const credId = btn.dataset.credId;
    const deviceName = btn.dataset.deviceName || "this passkey";
    if (!credId) return;
    const ok = await appConfirm({
      title: "Revoke passkey?",
      message: `Remove “${deviceName}” from @${card.dataset.username || "user"}? That device will no longer be able to sign in until a new passkey is added (device code or profile).`,
      confirmLabel: "Revoke passkey",
      variant: "danger",
    });
    if (!ok) return;
    btn.disabled = true;
    try {
      await api(
        `/api/admin/users/${encodeURIComponent(id)}/credentials/${encodeURIComponent(credId)}`,
        { method: "DELETE" }
      );
      if (st) st.textContent = `Revoked passkey “${deviceName}”`;
      await loadUsers();
    } catch (err) {
      if (st) {
        st.textContent = err.message || "Revoke failed";
        st.classList.add("error");
      }
    } finally {
      btn.disabled = false;
    }
    return;
  }

  let body = null;

  if (action === "edit-email") {
    const next = await appPrompt({
      title: "Edit email",
      message: `Correct the email for @${card.dataset.username || "user"}. Leave blank to clear.`,
      label: "Email",
      defaultValue: card.dataset.email || "",
      placeholder: "name@example.com",
      confirmLabel: "Save email",
    });
    if (next === null) return;
    body = { email: next.trim() };
  } else if (action === "toggle-lock") {
    const locked = card.querySelector(".badge-locked");
    const unlocking = !!locked;
    const ok = await appConfirm({
      title: unlocking ? "Unlock account?" : "Lock account?",
      message: unlocking
        ? `${who} will be able to sign in again.`
        : `${who} will not be able to sign in until unlocked.`,
      confirmLabel: unlocking ? "Unlock" : "Lock account",
      variant: unlocking ? "primary" : "danger",
    });
    if (!ok) return;
    body = { is_active: unlocking };
  } else if (action === "force-rereg") {
    const ok = await appConfirm({
      title: "Wipe all passkeys?",
      message: `This removes every passkey for ${who}. They must create a new passkey before signing in again.`,
      confirmLabel: "Wipe all passkeys",
      variant: "danger",
    });
    if (!ok) return;
    body = { force_re_register: true };
  }
  if (!body) return;
  btn.disabled = true;
  try {
    await api(`/api/admin/users/${encodeURIComponent(id)}`, { method: "PATCH", body });
    if (st) {
      if (action === "edit-email") st.textContent = body.email ? `Email set to ${body.email}` : "Email cleared";
      else if (action === "toggle-lock") st.textContent = body.is_active ? "Account unlocked" : "Account locked";
      else if (action === "force-rereg") st.textContent = "All passkeys wiped";
      else st.textContent = "User updated";
    }
    await loadUsers();
  } catch (err) {
    if (st) {
      st.textContent = err.message || "Update failed";
      st.classList.add("error");
    }
  } finally {
    btn.disabled = false;
  }
}

async function onUsersChange(e) {
  const select = e.target.closest('select[data-action="change-role"]');
  const card = e.target.closest(".admin-card");
  if (!select || !card) return;
  const id = card.dataset.userId;
  const prevRole = card.dataset.role || "patient";
  const nextRole = select.value;
  if (!nextRole || nextRole === prevRole) return;
  const who = card.querySelector("h4")?.textContent?.replace(/\s+/g, " ").trim() || "this user";
  const st = document.getElementById("admin-users-status");
  st?.classList.remove("error");

  const ok = await appConfirm(describeRoleChange(who, prevRole, nextRole));
  if (!ok) {
    select.value = prevRole;
    return;
  }
  select.disabled = true;
  try {
    await api(`/api/admin/users/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: { role: nextRole },
    });
    if (st) {
      st.textContent = `Updated @${card.dataset.username || "user"} to ${nextRole}`;
    }
    await loadUsers();
  } catch (err) {
    select.value = prevRole;
    if (st) {
      st.textContent = err.message || "Role update failed";
      st.classList.add("error");
    }
  } finally {
    select.disabled = false;
  }
}

async function loadInvites() {
  const box = document.getElementById("admin-invites-list");
  const st = document.getElementById("admin-invites-status");
  if (!box) return;
  try {
    const data = await api("/api/admin/invites");
    const invites = data.invites || [];
    if (!invites.length) {
      box.innerHTML = `<p class="empty-state">No invites yet — generate one above.</p>`;
      return;
    }
    box.innerHTML = invites
      .map((inv) => {
        const display = inv.code_display || formatInviteCode(inv.code);
        const active = inv.is_active && inv.remaining > 0;
        const badge = active
          ? `<span class="badge-ok">${inv.remaining} left</span>`
          : `<span class="badge-locked">Exhausted/off</span>`;
        return `
        <div class="admin-card" data-invite-id="${esc(inv.id)}">
          <div class="admin-code">${esc(display)}</div>
          <div class="meta">${esc(inv.label || "Invite")} · max ${inv.max_uses} · used ${inv.used_count} ${badge}</div>
          <div class="actions">
            <button type="button" class="secondary" data-action="copy">Copy code</button>
            <button type="button" class="ghost" data-action="toggle">${inv.is_active ? "Disable" : "Enable"}</button>
          </div>
        </div>`;
      })
      .join("");
  } catch (err) {
    if (st) {
      st.textContent = err.message || "Failed to load invites";
      st.classList.add("error");
    }
  }
}

function formatInviteCode(raw) {
  const d = String(raw || "").replace(/\D/g, "");
  if (d.length !== 8) return String(raw || "");
  return `${d.slice(0, 4)}-${d.slice(4)}`;
}

async function createInvite() {
  const st = document.getElementById("admin-invites-status");
  const btn = document.getElementById("btn-create-invite");
  st?.classList.remove("error");
  if (btn) btn.disabled = true;
  try {
    const data = await api("/api/admin/invites", {
      method: "POST",
      body: {
        label: document.getElementById("invite-label")?.value || "",
        max_uses: Number(document.getElementById("invite-max-uses")?.value || 1),
        expires_in_days: Number(document.getElementById("invite-expires-days")?.value || 0),
      },
    });
    const shown = data.code_display || formatInviteCode(data.invite?.code || "");
    if (st) st.textContent = `Created code ${shown}`;
    document.getElementById("invite-label").value = "";
    await loadInvites();
  } catch (err) {
    if (st) {
      st.textContent = err.message || "Create failed";
      st.classList.add("error");
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function onInvitesClick(e) {
  const btn = e.target.closest("button[data-action]");
  const card = e.target.closest(".admin-card");
  if (!btn || !card) return;
  const id = card.dataset.inviteId;
  const code = card.querySelector(".admin-code")?.textContent || "";
  if (btn.dataset.action === "copy") {
    try {
      await navigator.clipboard.writeText(code.trim());
      const st = document.getElementById("admin-invites-status");
      if (st) st.textContent = `Copied ${code.trim()}`;
    } catch {
      /* ignore */
    }
    return;
  }
  if (btn.dataset.action === "toggle") {
    const enable = btn.textContent.includes("Enable");
    const ok = await appConfirm({
      title: enable ? "Enable invite?" : "Disable invite?",
      message: enable
        ? `Code ${code.trim()} can be used again (if uses remain).`
        : `Code ${code.trim()} will stop working for new signups.`,
      confirmLabel: enable ? "Enable" : "Disable",
      variant: enable ? "primary" : "danger",
    });
    if (!ok) return;
    try {
      await api(`/api/admin/invites/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: { is_active: enable },
      });
      await loadInvites();
    } catch (err) {
      const st = document.getElementById("admin-invites-status");
      if (st) {
        st.textContent = err.message || "Update failed";
        st.classList.add("error");
      }
    }
  }
}

function packOptionsHTML(selectedKey = "") {
  const current = String(selectedKey || "");
  const opts = [`<option value=""${current === "" ? " selected" : ""}>None (More)</option>`];
  for (const p of packsCache) {
    opts.push(
      `<option value="${esc(p.key)}"${current === p.key ? " selected" : ""}>${esc(p.label || p.key)}</option>`
    );
  }
  return opts.join("");
}

function populateCreateTagPackSelect() {
  const sel = document.getElementById("tag-pack");
  if (!sel) return;
  const current = sel.value || "";
  sel.innerHTML = packOptionsHTML(current);
}

async function loadTagsAdmin() {
  const box = document.getElementById("admin-tags-list");
  const st = document.getElementById("admin-tags-status");
  if (!box) return;
  try {
    const [data, packsData] = await Promise.all([
      api("/api/admin/tags"),
      api("/api/packs").catch(() => ({ packs: [] })),
    ]);
    packsCache = packsData?.packs || [];
    systemPackMap = buildSystemTagPackMap(packsCache);
    populateCreateTagPackSelect();

    const tags = data.tags || [];
    if (!tags.length) {
      box.innerHTML = `<p class="empty-state">No tags</p>`;
      return;
    }
    box.innerHTML = tags
      .map((t, i) => {
        const onOff = t.is_active ? `<span class="badge-ok">On</span>` : `<span class="badge-locked">Off</span>`;
        const sys = t.is_system
          ? `<span class="badge-default" title="Built-in catalog tag — cannot be deleted">Default</span>`
          : `<span class="badge-custom" title="Admin-created tag">Custom</span>`;
        const usage =
          t.usage_count > 0
            ? ` · ${t.usage_count} log${t.usage_count === 1 ? "" : "s"}`
            : "";
        const packLabel = packLabelForTag(t, packsCache, systemPackMap);
        const packControl = t.is_system
          ? `<div class="admin-pack-readonly"><span class="badge-pack">Pack: ${esc(packLabel)}</span></div>`
          : `<label class="admin-pack-field">
              <span>Pack</span>
              <select class="admin-pack-select" data-action="tag-pack" aria-label="Condition pack for ${esc(t.label)}">
                ${packOptionsHTML(t.pack_key || "")}
              </select>
            </label>`;
        // Default (system) tags: no Delete control at all — only Enable/Disable
        const delBtn =
          t.can_delete && !t.is_system
            ? `<button type="button" class="ghost" data-action="delete">Delete</button>`
            : "";
        return `
        <div class="admin-card" data-tag-id="${esc(t.id)}" data-tag-key="${esc(t.key)}" data-tag-label="${esc(t.label)}" data-is-system="${t.is_system ? "1" : "0"}" data-pack-key="${esc(t.pack_key || "")}" data-usage="${t.usage_count || 0}">
          <div class="tag-row-head">
            <span class="tag-pos">${i + 1}</span>
            <h4>${esc(t.label)} ${onOff} ${sys}</h4>
          </div>
          <div class="meta">key: ${esc(t.key)}${usage}${t.is_system ? " · system catalog (not deletable)" : ""}</div>
          ${packControl}
          <div class="actions">
            <button type="button" class="secondary" data-action="up" title="Move up" aria-label="Move ${esc(t.label)} up">↑</button>
            <button type="button" class="secondary" data-action="down" title="Move down" aria-label="Move ${esc(t.label)} down">↓</button>
            <button type="button" class="ghost" data-action="rename">Rename</button>
            <button type="button" class="ghost" data-action="toggle">${t.is_active ? "Disable" : "Enable"}</button>
            ${delBtn}
          </div>
        </div>`;
      })
      .join("");
  } catch (err) {
    if (st) {
      st.textContent = err.message || "Failed to load tags";
      st.classList.add("error");
    }
  }
}

async function applyRecommendedTagOrder() {
  const st = document.getElementById("admin-tags-status");
  const ok = await appConfirm({
    title: "Reset tag order?",
    message:
      "Apply the recommended fast-entry order for default tags (side → region → sensation → conditions). Your custom order for those keys will be overwritten.",
    confirmLabel: "Reset order",
  });
  if (!ok) return;
  st?.classList.remove("error");
  try {
    await api("/api/admin/tags/apply-recommended", { method: "POST", body: {} });
    invalidateTagCatalog();
    if (st) st.textContent = "Recommended order applied";
    await loadTagsAdmin();
  } catch (err) {
    if (st) {
      st.textContent = err.message || "Failed";
      st.classList.add("error");
    }
  }
}

async function createTag() {
  const st = document.getElementById("admin-tags-status");
  const btn = document.getElementById("btn-create-tag");
  st?.classList.remove("error");
  const label = document.getElementById("tag-label")?.value.trim() || "";
  const key = document.getElementById("tag-key")?.value.trim() || "";
  const packSel = document.getElementById("tag-pack");
  const packKey = packSel ? packSel.value.trim() : "";
  if (!label) {
    if (st) {
      st.textContent = "Label required";
      st.classList.add("error");
    }
    return;
  }
  if (btn) btn.disabled = true;
  try {
    const body = { label, key };
    if (packKey) body.pack_key = packKey;
    await api("/api/admin/tags", { method: "POST", body });
    invalidateTagCatalog();
    if (st) st.textContent = "Tag created";
    document.getElementById("tag-label").value = "";
    document.getElementById("tag-key").value = "";
    if (packSel) packSel.value = "";
    await loadTagsAdmin();
  } catch (err) {
    if (st) {
      st.textContent = err.message || "Create failed";
      st.classList.add("error");
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function onTagsClick(e) {
  const btn = e.target.closest("button[data-action]");
  const card = e.target.closest(".admin-card");
  if (!btn || !card) return;
  const id = card.dataset.tagId;
  const st = document.getElementById("admin-tags-status");
  st?.classList.remove("error");
  try {
    if (btn.dataset.action === "up" || btn.dataset.action === "down") {
      await api(`/api/admin/tags/${encodeURIComponent(id)}/move`, {
        method: "POST",
        body: { direction: btn.dataset.action },
      });
    } else if (btn.dataset.action === "rename") {
      const next = await appPrompt({
        title: "Rename tag",
        label: "Display name",
        defaultValue: card.dataset.tagLabel || "",
        confirmLabel: "Save name",
      });
      if (next === null || !next.trim()) return;
      await api(`/api/admin/tags/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: { label: next.trim() },
      });
    } else if (btn.dataset.action === "toggle") {
      const enable = btn.textContent.includes("Enable");
      const label = card.dataset.tagLabel || "this tag";
      const ok = await appConfirm({
        title: enable ? "Enable tag?" : "Disable tag?",
        message: enable
          ? `"${label}" will appear on the check-in screen again.`
          : `"${label}" will be hidden from check-in (existing logs keep the text).`,
        confirmLabel: enable ? "Enable" : "Disable",
        variant: enable ? "primary" : "danger",
      });
      if (!ok) return;
      await api(`/api/admin/tags/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: { is_active: enable },
      });
    } else if (btn.dataset.action === "delete") {
      if (btn.disabled || card.dataset.isSystem === "1") {
        if (st) {
          st.textContent = "Default system tags cannot be deleted — disable them instead";
          st.classList.add("error");
        }
        return;
      }
      await deleteCustomTag(id, card.dataset.tagLabel || "this tag", st);
    }
    invalidateTagCatalog();
    await loadTagsAdmin();
  } catch (err) {
    if (st) {
      st.textContent = err.message || "Action failed";
      st.classList.add("error");
    }
  }
}

async function onTagsChange(e) {
  const select = e.target.closest('select[data-action="tag-pack"]');
  const card = e.target.closest(".admin-card");
  if (!select || !card) return;
  const id = card.dataset.tagId;
  const label = card.dataset.tagLabel || "tag";
  const prevPack = card.dataset.packKey || "";
  const nextPack = select.value.trim();
  const st = document.getElementById("admin-tags-status");
  st?.classList.remove("error");

  select.disabled = true;
  try {
    await api(`/api/admin/tags/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: { pack_key: nextPack || null },
    });
    card.dataset.packKey = nextPack;
    invalidateTagCatalog();
    if (st) {
      const packName = packLabelForTag(
        { is_system: false, pack_key: nextPack || null },
        packsCache,
        systemPackMap
      );
      st.textContent = `Set pack for “${label}” to ${packName}`;
    }
    await loadTagsAdmin();
  } catch (err) {
    select.value = prevPack;
    if (st) {
      st.textContent = err.message || "Could not update tag pack";
      st.classList.add("error");
    }
  } finally {
    select.disabled = false;
  }
}

/** Delete custom tag; if in use, require a replacement from the catalog. */
async function deleteCustomTag(id, label, st) {
  const usage = Number(
    document.querySelector(`.admin-card[data-tag-id="${CSS.escape(id)}"]`)?.dataset.usage || 0
  );
  let message = `Permanently remove "${label}" from the catalog?`;
  if (usage > 0) {
    message += ` It appears on ${usage} log${usage === 1 ? "" : "s"} — you will pick a replacement tag for those entries.`;
  } else {
    message += " It is not used on any logs.";
  }
  const ok = await appConfirm({
    title: "Delete custom tag?",
    message,
    confirmLabel: usage > 0 ? "Choose replacement…" : "Delete tag",
    variant: "danger",
  });
  if (!ok) return;

  try {
    await api(`/api/admin/tags/${encodeURIComponent(id)}`, {
      method: "DELETE",
      body: {},
    });
    if (st) {
      st.textContent = `Deleted "${label}"`;
      st.classList.remove("error");
    }
    return;
  } catch (err) {
    if (err.status !== 409 || !err.data?.needs_replacement) {
      throw err;
    }
    const reps = err.data.replacements || [];
    if (!reps.length) {
      throw new Error("Tag is in use but no replacement tags exist — create or enable another tag first");
    }
    const replaceWith = await appSelect({
      title: "Replacement tag",
      message: `"${label}" is on ${err.data.usage_count} log(s). Choose which tag should replace it:`,
      label: "Replace with",
      options: reps.map((r) => ({
        value: r.key,
        label: `${r.label} (${r.key})${r.is_active ? "" : " — disabled"}`,
      })),
      confirmLabel: "Replace & delete",
    });
    if (!replaceWith) return;
    await api(`/api/admin/tags/${encodeURIComponent(id)}`, {
      method: "DELETE",
      body: { replace_with: replaceWith },
    });
    if (st) {
      st.textContent = `Deleted "${label}" and rewrote logs → ${replaceWith}`;
      st.classList.remove("error");
    }
  }
}

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/"/g, "&quot;");
}
