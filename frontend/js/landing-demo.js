/* Landing "See a demo": runs on hard-coded fake data, in memory only.
   No fetch, no localStorage/sessionStorage/IndexedDB, nothing is read or saved. */

export const DEMO_TAGS = ["Stiff", "Morning", "After walk", "Numbness"];

export const DEMO_SEED = [
  { pain: 3, tags: ["Stiff", "Morning"], when: "Mon, 8:10 am" },
  { pain: 6, tags: ["After walk"], when: "Sun, 5:45 pm" },
  { pain: 4, tags: ["Numbness"], when: "Sat, 2:30 pm" },
];

export function painLevel(pain) {
  if (pain <= 3) return "low";
  if (pain <= 6) return "mid";
  return "high";
}

/** Returns a new list with the sample entry first (max 6 kept). Pure. */
export function addDemoEntry(entries, pain, tags, when = "Just now") {
  const p = Number(pain);
  if (!Number.isInteger(p) || p < 1 || p > 10) return entries.slice();
  const clean = DEMO_TAGS.filter((t) => (tags || []).includes(t));
  return [{ pain: p, tags: clean, when }, ...entries].slice(0, 6);
}

export function describeEntry(e) {
  const tags = e.tags.length ? e.tags.join(" · ") : "No tags";
  return `${e.when} — pain ${e.pain}. ${tags}`;
}

export function initDemo(doc) {
  const root = doc.getElementById("demo-app");
  if (!root) return;
  const list = doc.getElementById("demo-list");
  const painBtns = Array.from(root.querySelectorAll("[data-demo-pain]"));
  const tagBtns = Array.from(root.querySelectorAll("[data-demo-tag]"));
  const addBtn = doc.getElementById("demo-add");
  let entries = DEMO_SEED.slice();
  let pain = 0;
  const tags = new Set();

  const render = () => {
    list.textContent = "";
    for (const e of entries) {
      const li = doc.createElement("li");
      li.className = `lp-demo-entry lp-demo-entry--${painLevel(e.pain)}`;
      li.textContent = describeEntry(e);
      list.appendChild(li);
    }
  };

  painBtns.forEach((b) =>
    b.addEventListener("click", () => {
      pain = Number(b.dataset.demoPain);
      painBtns.forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      addBtn.disabled = false;
    })
  );
  tagBtns.forEach((b) =>
    b.addEventListener("click", () => {
      const t = b.dataset.demoTag;
      if (tags.has(t)) tags.delete(t);
      else tags.add(t);
      b.setAttribute("aria-pressed", String(tags.has(t)));
    })
  );
  addBtn.addEventListener("click", () => {
    entries = addDemoEntry(entries, pain, Array.from(tags));
    render();
  });
  render();
}
