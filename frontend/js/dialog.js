/**
 * In-app dialogs (confirm / prompt / select) — no browser native popups.
 */
import { activateModal } from "./a11y.js";

let root = null;
let resolveFn = null;
let wired = false;
let releaseModal = null;
let customConfirmAction = null;

function ensureRoot() {
  if (!root) {
    root = document.getElementById("app-dialog");
  }
  if (!root) {
    root = document.createElement("div");
    root.id = "app-dialog";
    root.className = "app-dialog";
    root.hidden = true;
    root.innerHTML = `
      <div class="app-dialog-backdrop" data-dialog-dismiss></div>
      <div class="app-dialog-panel" role="dialog" aria-modal="true" aria-labelledby="app-dialog-title">
        <h3 id="app-dialog-title" class="app-dialog-title"></h3>
        <p class="app-dialog-message"></p>
        <div class="app-dialog-field" hidden>
          <label class="app-dialog-label">
            <span class="app-dialog-label-text"></span>
            <input type="text" class="app-dialog-input" autocomplete="off" />
            <select class="app-dialog-select" hidden></select>
            <textarea class="app-dialog-textarea" readonly rows="10" hidden></textarea>
          </label>
        </div>
        <p class="app-dialog-status status" role="status" aria-live="polite" hidden></p>
        <div class="app-dialog-actions">
          <button type="button" class="secondary app-dialog-cancel">Cancel</button>
          <button type="button" class="primary app-dialog-confirm">OK</button>
        </div>
      </div>`;
    document.body.appendChild(root);
  }

  if (!wired) {
    wire(root);
    wired = true;
  }
  return root;
}

function wire(el) {
  const backdrop = el.querySelector("[data-dialog-dismiss]");
  const cancel = el.querySelector(".app-dialog-cancel");
  const confirm = el.querySelector(".app-dialog-confirm");
  const input = el.querySelector(".app-dialog-input");

  backdrop?.addEventListener("click", () => close(null));
  cancel?.addEventListener("click", () => close(null));
  confirm?.addEventListener("click", () => {
    if (typeof customConfirmAction === "function") {
      customConfirmAction();
      return;
    }
    const field = el.querySelector(".app-dialog-field");
    const select = el.querySelector(".app-dialog-select");
    if (field && !field.hidden) {
      if (select && !select.hidden) {
        close(select.value);
      } else {
        close(input.value);
      }
    } else {
      close(true);
    }
  });
  input?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      close(input.value);
    }
  });
}

function openModal(el, initialFocus) {
  el.hidden = false;
  document.body.classList.add("dialog-open");
  releaseModal?.({ restoreFocus: false });
  const panel = el.querySelector(".app-dialog-panel") || el;
  releaseModal = activateModal(panel, {
    onEscape: () => close(null),
    initialFocus,
  });
}

function resetOptionalParts(el) {
  customConfirmAction = null;
  el.querySelector(".app-dialog-panel")?.classList.remove("is-wide");
  const textarea = el.querySelector(".app-dialog-textarea");
  if (textarea) {
    textarea.hidden = true;
    textarea.value = "";
  }
  const st = el.querySelector(".app-dialog-status");
  if (st) {
    st.hidden = true;
    st.textContent = "";
    st.classList.remove("error");
  }
}

function close(value) {
  if (!root || root.hidden) return;
  customConfirmAction = null;
  root.hidden = true;
  document.body.classList.remove("dialog-open");
  const release = releaseModal;
  releaseModal = null;
  release?.({ restoreFocus: true });
  const fn = resolveFn;
  resolveFn = null;
  if (fn) fn(value);
}

/**
 * @returns {Promise<boolean>}
 */
export function appConfirm({
  title = "Confirm",
  message = "",
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  variant = "primary",
} = {}) {
  const el = ensureRoot();
  return new Promise((resolve) => {
    resetOptionalParts(el);
    resolveFn = (v) => resolve(v === true);
    el.querySelector(".app-dialog-title").textContent = title;
    const msg = el.querySelector(".app-dialog-message");
    msg.textContent = message;
    msg.hidden = !message;
    el.querySelector(".app-dialog-field").hidden = true;
    const select = el.querySelector(".app-dialog-select");
    if (select) {
      select.hidden = true;
      select.innerHTML = "";
    }
    const cancel = el.querySelector(".app-dialog-cancel");
    const confirmBtn = el.querySelector(".app-dialog-confirm");
    cancel.hidden = false;
    cancel.textContent = cancelLabel;
    confirmBtn.textContent = confirmLabel;
    confirmBtn.classList.toggle("danger", variant === "danger");
    confirmBtn.classList.toggle("primary", variant !== "danger");
    openModal(el, confirmBtn);
  });
}

/**
 * @returns {Promise<string|null>}
 */
export function appPrompt({
  title = "Enter a value",
  message = "",
  label = "Value",
  defaultValue = "",
  confirmLabel = "Save",
  cancelLabel = "Cancel",
  placeholder = "",
} = {}) {
  const el = ensureRoot();
  return new Promise((resolve) => {
    resetOptionalParts(el);
    resolveFn = (v) => {
      if (v === null || v === true) {
        resolve(null);
        return;
      }
      resolve(String(v));
    };
    el.querySelector(".app-dialog-title").textContent = title;
    const msg = el.querySelector(".app-dialog-message");
    msg.textContent = message;
    msg.hidden = !message;
    el.querySelector(".app-dialog-field").hidden = false;
    el.querySelector(".app-dialog-label-text").textContent = label;
    const input = el.querySelector(".app-dialog-input");
    const select = el.querySelector(".app-dialog-select");
    if (select) {
      select.hidden = true;
      select.innerHTML = "";
    }
    input.hidden = false;
    input.value = defaultValue;
    input.placeholder = placeholder;
    const cancel = el.querySelector(".app-dialog-cancel");
    const confirmBtn = el.querySelector(".app-dialog-confirm");
    cancel.hidden = false;
    cancel.textContent = cancelLabel;
    confirmBtn.textContent = confirmLabel;
    confirmBtn.classList.remove("danger");
    confirmBtn.classList.add("primary");
    openModal(el, input);
    input.select();
  });
}

/**
 * Select from a list of options.
 * @param {{ title?: string, message?: string, label?: string, options: {value:string,label:string}[], confirmLabel?: string, cancelLabel?: string }} opts
 * @returns {Promise<string|null>}
 */
export function appSelect({
  title = "Choose",
  message = "",
  label = "Option",
  options = [],
  confirmLabel = "Continue",
  cancelLabel = "Cancel",
} = {}) {
  const el = ensureRoot();
  return new Promise((resolve) => {
    resetOptionalParts(el);
    resolveFn = (v) => {
      if (v === null || v === true) {
        resolve(null);
        return;
      }
      resolve(String(v));
    };
    el.querySelector(".app-dialog-title").textContent = title;
    const msg = el.querySelector(".app-dialog-message");
    msg.textContent = message;
    msg.hidden = !message;
    el.querySelector(".app-dialog-field").hidden = false;
    el.querySelector(".app-dialog-label-text").textContent = label;
    const input = el.querySelector(".app-dialog-input");
    const select = el.querySelector(".app-dialog-select");
    input.hidden = true;
    select.hidden = false;
    select.innerHTML = options
      .map((o) => `<option value="${escapeAttr(o.value)}">${escapeText(o.label)}</option>`)
      .join("");
    const cancel = el.querySelector(".app-dialog-cancel");
    const confirmBtn = el.querySelector(".app-dialog-confirm");
    cancel.hidden = false;
    cancel.textContent = cancelLabel;
    confirmBtn.textContent = confirmLabel;
    confirmBtn.classList.remove("danger");
    confirmBtn.classList.add("primary");
    openModal(el, select);
  });
}

/**
 * Show read-only selectable text with a Copy button (replaces window.prompt).
 * @param {{ title?: string, message?: string, label?: string, text?: string, copyLabel?: string, closeLabel?: string }} opts
 * @returns {Promise<void>}
 */
export function appShareText({
  title = "Share summary",
  message = "",
  label = "Summary text",
  text = "",
  copyLabel = "Copy",
  closeLabel = "Close",
} = {}) {
  const el = ensureRoot();
  return new Promise((resolve) => {
    resetOptionalParts(el);
    resolveFn = () => resolve();
    el.querySelector(".app-dialog-panel")?.classList.add("is-wide");
    el.querySelector(".app-dialog-title").textContent = title;
    const msg = el.querySelector(".app-dialog-message");
    msg.textContent = message;
    msg.hidden = !message;
    el.querySelector(".app-dialog-field").hidden = false;
    el.querySelector(".app-dialog-label-text").textContent = label;
    const input = el.querySelector(".app-dialog-input");
    const select = el.querySelector(".app-dialog-select");
    const textarea = el.querySelector(".app-dialog-textarea");
    const st = el.querySelector(".app-dialog-status");
    if (input) input.hidden = true;
    if (select) {
      select.hidden = true;
      select.innerHTML = "";
    }
    if (textarea) {
      textarea.hidden = false;
      textarea.readOnly = true;
      textarea.value = String(text ?? "");
    }
    const cancel = el.querySelector(".app-dialog-cancel");
    const confirmBtn = el.querySelector(".app-dialog-confirm");
    cancel.hidden = false;
    cancel.textContent = closeLabel;
    confirmBtn.textContent = copyLabel;
    confirmBtn.classList.remove("danger");
    confirmBtn.classList.add("primary");

    customConfirmAction = async () => {
      if (st) {
        st.hidden = false;
        st.classList.remove("error");
      }
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(String(text ?? ""));
          if (st) st.textContent = "Copied to clipboard";
          return;
        }
      } catch {
        /* fall back to selecting the textarea */
      }
      if (textarea) {
        textarea.focus();
        textarea.select();
      }
      if (st) st.textContent = "Text selected — copy with Ctrl+C / Cmd+C";
    };

    openModal(el, textarea || confirmBtn);
    if (textarea) {
      textarea.select();
    }
  });
}

function escapeAttr(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;");
}
function escapeText(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;");
}
