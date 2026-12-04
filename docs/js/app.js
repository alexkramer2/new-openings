// Saved Jobs home page: the jobs the signed-in person saved with "Add to List"
// in the extension, loaded from Supabase. Not signed in → the sign-in page.
//   ?demo        – show sample jobs instead (no sign-in), for design reviews
//   ?demo&empty  – demo with no saved jobs, to see the empty card
import { SAMPLE_SAVED_JOBS } from "./sample-saved.js";
import { supabase, displayName } from "./supabase-client.js";
import { gmailReady, isConnected, savedToken, connect, findUpdates, lastChecked, threadLink } from "./gmail.js";
import { extensionGmail, askExtension } from "./extension.js";

const params = new URLSearchParams(location.search);
const DEMO = params.has("demo");
const FILTER_KEY = "savedJobsTypeFilter";
const ARC_LENGTH = 2 * Math.PI * 29; // circumference of the match arc (r = 29)
const NOT_LISTED = { type: "Type not listed", field: "Field not listed", setting: "Setting not listed", pay: "Pay not listed" };

const grid = document.getElementById("job-grid");
const cardTemplate = document.getElementById("job-card");
const emptyTemplate = document.getElementById("empty-card");

// ---------- Saved jobs ----------

let savedJobs = [];
let loadError = "";
let school = ""; // from the quiz, through the account's profile (for the alumni link)

// Each row's `job` is the card as the extension showed it when it was saved
// (including match % and tag colors); `rowId` is kept so it can be removed.
async function loadSaved() {
  if (DEMO) return params.has("empty") ? [] : SAMPLE_SAVED_JOBS;
  const query = (columns) =>
    supabase.from("saved_jobs").select(columns).order("saved_at", { ascending: false });
  let { data, error } = await query(
    "id, job, saved_at, status, applied_at, pinned, pinned_at, trashed_at, removed_at, removed_kept, email_update, email_update_at, email_thread"
  );
  if (error) ({ data, error } = await query(
    "id, job, saved_at, status, applied_at, pinned, pinned_at, trashed_at, removed_at, removed_kept"
  ));
  if (error) ({ data, error } = await query("id, job, saved_at, status, applied_at, pinned, pinned_at, trashed_at"));
  if (error) ({ data, error } = await query("id, job, saved_at, status, applied_at, pinned, pinned_at"));
  // Before newer columns exist in the database, load without them.
  if (error) ({ data, error } = await query("id, job, saved_at, status, applied_at"));
  if (error) ({ data, error } = await query("id, job, saved_at"));
  if (error) {
    loadError = "Your saved jobs couldn’t load. Refresh the page to try again.";
    return [];
  }
  return data.map((row) => ({
    ...row.job,
    rowId: row.id,
    savedAt: row.saved_at,
    status: row.status ?? "saved",
    appliedAt: row.applied_at ?? null,
    pinned: Boolean(row.pinned),
    pinnedAt: row.pinned_at ?? null,
    trashedAt: row.trashed_at ?? null,
    removedAt: row.removed_at ?? null,
    removedKept: Boolean(row.removed_kept),
    emailUpdate: row.email_update ?? null,
    emailUpdateAt: row.email_update_at ?? null,
    emailThread: row.email_thread ?? null
  }));
}

// Pin / unpin: pinned jobs show first, newest pin first.
async function setPinned(job, pinned) {
  const previous = { pinned: job.pinned, pinnedAt: job.pinnedAt };
  job.pinned = pinned;
  job.pinnedAt = pinned ? new Date().toISOString() : null;
  if (DEMO || !job.rowId) return true;
  const { data, error } = await supabase
    .from("saved_jobs")
    .update({ pinned, pinned_at: job.pinnedAt })
    .eq("id", job.rowId)
    .select("id");
  // No error but nothing changed means the database didn't allow it.
  const failed = error || !data?.length;
  if (failed) {
    Object.assign(job, previous);
    notify(`Couldn’t ${pinned ? "pin" : "unpin"} that job${error ? `: ${error.message}` : "."} Try refreshing the page.`);
  }
  return !failed;
}

// A short message above the filters (for things that didn't save).
function notify(message) {
  let note = document.getElementById("notice");
  if (!note) {
    note = Object.assign(document.createElement("p"), { id: "notice", className: "notice" });
    note.setAttribute("role", "status");
    document.getElementById("filters").before(note);
  }
  note.textContent = message;
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => note.remove(), 8000);
}

// Mark Applied / Undo: "applied" or back to "saved" (to apply).
async function setStatus(job, status) {
  const previous = { status: job.status, appliedAt: job.appliedAt };
  job.status = status;
  job.appliedAt = status === "applied" ? new Date().toISOString() : null;
  if (DEMO || !job.rowId) return true;
  const { error } = await supabase
    .from("saved_jobs")
    .update({ status, applied_at: job.appliedAt })
    .eq("id", job.rowId);
  if (error) Object.assign(job, previous);
  return !error;
}

// Email updates found in Gmail, by kind
const UPDATE_LABELS = {
  call: { banner: "Call Requested", pill: "Call", text: (company) => `${company} wants to set up a call` },
  interview: { banner: "Interview", pill: "Interview", text: (company) => `${company} wants to set up an interview` }
};

// Saves what Gmail found (only the kind, date and conversation id).
async function saveEmailUpdate(job, update) {
  const fields = { emailUpdate: update.kind, emailUpdateAt: update.at, emailThread: update.thread };
  if (!DEMO && job.rowId) {
    const { error } = await supabase
      .from("saved_jobs")
      .update({ email_update: update.kind, email_update_at: update.at, email_thread: update.thread })
      .eq("id", job.rowId);
    if (error) return false;
  }
  Object.assign(job, fields);
  return true;
}

// Removed posting → "Keep": stays on the list with the red banner, no longer faded.
async function keepRemoved(job) {
  if (!DEMO && job.rowId) {
    const { data, error } = await supabase
      .from("saved_jobs")
      .update({ removed_kept: true })
      .eq("id", job.rowId)
      .select("id");
    if (error || !data?.length) {
      notify("Couldn’t keep that job. Try refreshing the page.");
      return false;
    }
  }
  job.removedKept = true;
  return true;
}

// ---------- Trash: ✕ moves a job here; it can be restored or deleted for good ----------

let trashedJobs = [];
let inTrash = location.hash === "#trash";

async function setTrashed(job, trashed) {
  const trashedAt = trashed ? new Date().toISOString() : null;
  if (!DEMO && job.rowId) {
    const { data, error } = await supabase
      .from("saved_jobs")
      .update({ trashed_at: trashedAt })
      .eq("id", job.rowId)
      .select("id");
    if (error || !data?.length) {
      notify(
        error && /trashed_at/.test(error.message)
          ? "The trash isn’t set up yet, so the job wasn’t moved."
          : "Couldn’t move that job. Try refreshing the page."
      );
      return false;
    }
  }
  job.trashedAt = trashedAt;
  if (trashed) {
    savedJobs = savedJobs.filter((j) => j !== job);
    trashedJobs.unshift(job);
  } else {
    trashedJobs = trashedJobs.filter((j) => j !== job);
    savedJobs.push(job);
  }
  return true;
}

async function deleteForever(jobs) {
  if (!DEMO) {
    const ids = jobs.map((job) => job.rowId).filter(Boolean);
    if (ids.length) {
      const { error } = await supabase.from("saved_jobs").delete().in("id", ids);
      if (error) {
        notify("Couldn’t delete. Try again.");
        return false;
      }
    }
  }
  trashedJobs = trashedJobs.filter((j) => !jobs.includes(j));
  return true;
}

let typeFilter = "Any";
try {
  typeFilter = localStorage.getItem(FILTER_KEY) ?? "Any";
} catch {}

// ---------- Cards ----------

function matchLevel(percent) {
  if (percent > 75) return "is-high";
  if (percent >= 60) return "is-medium";
  return "is-low";
}

function renderCard(job, index) {
  const card = cardTemplate.content.firstElementChild.cloneNode(true);
  card.dataset.jobId = job.id ?? "";
  card.style.animationDelay = `${Math.min(index, 12) * 40}ms`;

  // textContent (not innerHTML) so text from job sites can't inject markup
  for (const el of card.querySelectorAll("[data-field]")) {
    el.textContent = job[el.dataset.field] ?? NOT_LISTED[el.dataset.field] ?? "";
  }
  // company / location rows with nothing in them (jobs added by link) are hidden
  for (const meta of card.querySelectorAll(".card__meta")) {
    meta.hidden = !meta.querySelector("[data-field]").textContent.trim();
  }

  // Green fits the quiz answers; gray doesn't fit or wasn't listed.
  for (const tag of card.querySelectorAll(".tag")) {
    const field = tag.dataset.field;
    const unknown = job[field] == null;
    tag.classList.toggle("tag--unknown", unknown);
    tag.classList.toggle("tag--fit", !unknown && job.fits?.[field] === true);
  }

  // The title opens the real posting. The extension (if installed) notes which
  // job was opened, to recognize the application afterwards.
  const link = card.querySelector(".card__link");
  link.title = job.title ?? ""; // full title on hover, since long ones are cut off
  if (job.url) link.href = job.url;
  else link.removeAttribute("target");
  link.addEventListener("click", () => {
    window.postMessage({ source: "new-openings-site", type: "opened-job", jobId: job.id }, location.origin);
  });

  // Applied: green check circle on the corner, Undo in the middle on hover,
  // and the card fades back.
  // Not applied: a "Mark Applied" button for applications the extension missed.
  const isApplied = job.status === "applied";
  // Removed: the extension found the posting was taken down. A red banner like
  // Applied, faded, with Send to Trash / Keep on hover. Kept: banner stays, not faded.
  const isRemoved = Boolean(job.removedAt) && !isApplied;
  card.querySelector(".card__applied").hidden = !isApplied;
  card.querySelector(".card__undo").hidden = !isApplied;
  card.querySelector(".card__removed").hidden = !isRemoved;
  card.querySelector(".card__removed-actions").hidden = !isRemoved || Boolean(job.removedKept);
  card.classList.toggle("is-applied", isApplied);
  card.classList.toggle("is-removed", isRemoved);

  // Email update (from Gmail): a yellow banner instead of the green Applied one,
  // "almost there". The card isn't faded; hovering shows Open Email.
  const update = isApplied && UPDATE_LABELS[job.emailUpdate] ? job.emailUpdate : null;
  card.classList.toggle("has-update", Boolean(update));
  card.querySelector(".card__update").hidden = !update;
  if (update) {
    card.querySelector(".card__applied").hidden = true;
    card.querySelector(".card__undo").hidden = true;
    card.querySelector(".card__update-text").textContent = UPDATE_LABELS[update].banner;
    // (svg elements have no .hidden property, so set the attribute)
    card.querySelector(".card__update-icon--call").toggleAttribute("hidden", update !== "call");
    card.querySelector(".card__update-icon--interview").toggleAttribute("hidden", update !== "interview");
    const open = card.querySelector(".card__open-email");
    open.hidden = !job.emailThread;
    if (job.emailThread) open.href = threadLink(job.emailThread);
    open.setAttribute("aria-label", `Open the email from ${job.company ?? "the company"} in Gmail`);
  } else {
    card.querySelector(".card__open-email").hidden = true;
  }
  card.classList.toggle("is-kept", isRemoved && Boolean(job.removedKept));
  const mark = card.querySelector(".card__mark");
  mark.hidden = isApplied || isRemoved;
  mark.setAttribute("aria-label", `Mark ${job.title} as applied`);

  const changeStatus = async (button, status) => {
    button.disabled = true;
    const ok = await setStatus(job, status);
    if (!ok) {
      button.disabled = false;
      button.textContent = "Try Again";
      return;
    }
    render(); // updates the counts, filters and order
  };
  mark.addEventListener("click", () => changeStatus(mark, "applied"));

  // Pin: a round tack button beside Mark Applied; pinned jobs move to the top
  // and get a thin "Pinned" line.
  const pin = card.querySelector(".card__pin");
  card.querySelector(".card__pinned").hidden = !job.pinned;
  card.classList.toggle("is-pinned", Boolean(job.pinned));
  pin.setAttribute("aria-pressed", String(Boolean(job.pinned)));
  pin.title = job.pinned ? "Unpin" : "Pin to the top";
  pin.setAttribute("aria-label", `${job.pinned ? "Unpin" : "Pin"} ${job.title}`);
  pin.addEventListener("click", async () => {
    pin.disabled = true;
    const ok = await setPinned(job, !job.pinned);
    pin.disabled = false;
    if (!ok) return; // notify() already said why
    render();
    // keep keyboard focus on the same job's pin after it moves
    [...grid.querySelectorAll(".card")]
      .find((c) => c.querySelector(".card__title")?.textContent === (job.title ?? ""))
      ?.querySelector(".card__pin")
      ?.focus();
  });
  const toTrash = card.querySelector(".card__removed-trash");
  const keep = card.querySelector(".card__removed-keep");
  toTrash.setAttribute("aria-label", `Send ${job.title} to the trash`);
  keep.setAttribute("aria-label", `Keep ${job.title} on your list`);
  toTrash.addEventListener("click", async () => {
    card.classList.add("is-leaving");
    if (!(await setTrashed(job, true))) card.classList.remove("is-leaving");
    else {
      renderTrashButton();
      setTimeout(render, 200);
    }
  });
  keep.addEventListener("click", async () => {
    keep.disabled = true;
    if (await keepRemoved(job)) render();
    else keep.disabled = false;
  });

  const undo = card.querySelector(".card__undo");
  undo.setAttribute("aria-label", `Undo applied for ${job.title}`);
  undo.addEventListener("click", () => changeStatus(undo, "saved"));

  const match = card.querySelector(".match");
  const arc = card.querySelector(".match__arc");
  arc.style.strokeDasharray = ARC_LENGTH;
  arc.style.strokeDashoffset = ARC_LENGTH;
  if (typeof job.match === "number") {
    match.classList.add(matchLevel(job.match));
    match.setAttribute("aria-label", `${job.match}% match`);
    card.querySelector(".match__percent").textContent = `${job.match}%`;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        arc.style.strokeDashoffset = ARC_LENGTH * (1 - job.match / 100);
      })
    );
  } else {
    // a job you added by link: no quiz match, so the circle just says "Added"
    match.classList.add("is-none");
    match.setAttribute("aria-label", "Added by you, no match score");
    card.querySelector(".match__percent").textContent = "—";
    card.querySelector(".match__word").textContent = "Added";
  }

  const remove = card.querySelector(".card__remove");
  remove.setAttribute("aria-label", `Move ${job.title} to the trash`);
  remove.title = "Move to trash";
  remove.addEventListener("click", async () => {
    card.classList.add("is-leaving");
    if (!(await setTrashed(job, true))) card.classList.remove("is-leaving");
    else {
      renderTrashButton();
      setTimeout(render, 200); // let the card slide out first
    }
  });

  // In the trash: Restore and Delete Forever instead of the usual buttons.
  if (job.trashedAt) {
    card.classList.add("is-trashed");
    const actions = document.createElement("div");
    actions.className = "card__trash-actions";
    const restore = Object.assign(document.createElement("button"), {
      className: "card__trash-button",
      type: "button",
      textContent: "Restore"
    });
    restore.setAttribute("aria-label", `Restore ${job.title} to Saved Jobs`);
    restore.addEventListener("click", async () => {
      if (await setTrashed(job, false)) {
        renderTrashButton();
        render();
      }
    });
    const destroy = Object.assign(document.createElement("button"), {
      className: "card__trash-button card__trash-button--delete",
      type: "button",
      textContent: "Delete"
    });
    destroy.setAttribute("aria-label", `Delete ${job.title} forever`);
    destroy.addEventListener("click", async () => {
      if (!confirm(`Delete “${job.title}” forever? This can’t be undone.`)) return;
      if (await deleteForever([job])) {
        renderTrashButton();
        render();
      }
    });
    actions.append(restore, destroy);
    card.append(actions);
  }

  setUpInfo(card, job);
  setUpPeople(card, job);
  return card;
}

function renderEmpty() {
  const empty = emptyTemplate.content.firstElementChild.cloneNode(true);
  if (loadError) {
    empty.querySelector(".empty__title").textContent = "Something went wrong";
    empty.querySelector(".empty__body").textContent = loadError;
  } else if (savedJobs.length && filters.status) {
    empty.querySelector(".empty__title").textContent =
      filters.status === "applied" ? "No applications yet" : "You’ve applied to everything";
    empty.querySelector(".empty__body").textContent =
      filters.status === "applied"
        ? "Jobs you apply to show up here, either on their own or with “Mark Applied.”"
        : "Nice work. Set Status to “Any” to see your whole list.";
  } else if (savedJobs.length && typeFilter === "Any") {
    // Something is saved, but the other filters hide it all.
    empty.querySelector(".empty__title").textContent = "No saved jobs match";
    empty.querySelector(".empty__body").textContent = "Try changing or clearing the filters above.";
  } else if (savedJobs.length && typeFilter !== "Any") {
    // Something is saved, but not of the chosen type.
    empty.querySelector(".empty__title").textContent =
      typeFilter === "Internship" ? "No internships saved" : "No full-time jobs saved";
    empty.querySelector(".empty__body").textContent = "Set Type to “Any” to see everything on your list.";
  }
  return empty;
}

// ---------- Sort and filters ----------

const FILTERS_KEY = "savedJobsFilters";
const controls = {
  sort: document.getElementById("sort"),
  status: document.getElementById("status"),
  setting: document.getElementById("setting"),
  field: document.getElementById("field"),
  location: document.getElementById("location")
};
const payToggle = document.getElementById("pay-toggle");

let filters = { sort: "match", status: "", setting: "", field: "", location: "", meetsPay: false };
try {
  filters = { ...filters, ...JSON.parse(localStorage.getItem(FILTERS_KEY)) };
} catch {}

function saveFilters() {
  try {
    localStorage.setItem(FILTERS_KEY, JSON.stringify(filters));
  } catch {}
}

// "$54,400-$70,500/yr" → 54400; "$22-$25/hr" → 22 × 2080 hours. No pay → -1 (last).
function yearlyPay(pay) {
  const amount = Number(String(pay ?? "").match(/[\d,.]+/)?.[0]?.replace(/,/g, ""));
  if (!amount) return -1;
  return /hr|hour/i.test(pay) ? amount * 2080 : /k\b/i.test(pay) ? amount * 1000 : amount;
}

// "Kansas City, Missouri" → "Missouri"; "Remote" stays "Remote".
function placeOf(job) {
  const location = job.location?.trim();
  if (!location) return "";
  return location.split(",").pop().trim();
}

// Field and Location choices come from what's actually saved.
function fillChoices(select, values, label) {
  const current = filters[select.id];
  const options = [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b));
  if (current && !options.includes(current)) options.push(current);
  select.replaceChildren(
    new Option(`${label}: Any`, ""),
    ...options.map((value) => new Option(value, value))
  );
  select.value = current;
}

function syncControls() {
  fillChoices(controls.field, savedJobs.map((job) => job.field), "Field");
  fillChoices(controls.location, savedJobs.map(placeOf), "Location");
  for (const [key, select] of Object.entries(controls)) {
    select.value = filters[key];
    select.classList.toggle("is-on", key !== "sort" && Boolean(filters[key]));
  }
  payToggle.setAttribute("aria-pressed", String(filters.meetsPay));
}

for (const [key, select] of Object.entries(controls)) {
  select.addEventListener("change", () => {
    filters[key] = select.value;
    saveFilters();
    syncControls();
    render();
  });
}

payToggle.addEventListener("click", () => {
  filters.meetsPay = !filters.meetsPay;
  saveFilters();
  syncControls();
  render();
  autoCheckGmail();
});

const SORTS = {
  // Best Match: jobs still to apply for first, then applied ones, each by match.
  match: (a, b) =>
    (a.job.status === "applied") - (b.job.status === "applied") || (b.match ?? -1) - (a.match ?? -1),
  newest: (a, b) => (b.savedAt ?? "").localeCompare(a.savedAt ?? "") || a.order - b.order,
  pay: (a, b) => yearlyPay(b.pay) - yearlyPay(a.pay) || (b.match ?? -1) - (a.match ?? -1),
  company: (a, b) => (a.company ?? "").localeCompare(b.company ?? "")
};

function render() {
  renderNotifications();
  document.body.classList.toggle("is-trash-view", inTrash);
  trashBar.hidden = !inTrash;
  if (inTrash) {
    renderTrash();
    return;
  }
  // Jobs whose type wasn't listed only show under "Any".
  const jobs = savedJobs
    .map((job, order) => ({ job, order, savedAt: job.savedAt, match: job.match, pay: job.pay, company: job.company }))
    .filter(({ job }) => !filters.status || job.status === filters.status)
    .filter(({ job }) => typeFilter === "Any" || job.type === typeFilter)
    .filter(({ job }) => !filters.setting || job.setting === filters.setting)
    .filter(({ job }) => !filters.field || job.field === filters.field)
    .filter(({ job }) => !filters.location || placeOf(job) === filters.location)
    // Meets My Pay: the pay tag was green (fits the quiz's minimum) when saved.
    .filter(({ job }) => !filters.meetsPay || job.fits?.pay === true)
    .sort(SORTS[filters.sort] ?? SORTS.match)
    // pinned jobs always come first (newest pin first), whatever the sort
    .sort((a, b) => Number(Boolean(b.job.pinned)) - Number(Boolean(a.job.pinned)) ||
      (a.job.pinned ? (b.job.pinnedAt ?? "").localeCompare(a.job.pinnedAt ?? "") : 0))
    .map(({ job }) => job);
  grid.replaceChildren(...(jobs.length ? jobs.map(renderCard) : [renderEmpty()]));
  renderProgress();
}

// ---------- Trash view and the trash button (bottom right) ----------

const trashBar = document.getElementById("trash-bar");
const trashButton = document.getElementById("trash-button");
const trashCount = trashButton.querySelector(".trash-button__count");

function renderTrash() {
  const jobs = [...trashedJobs].sort((a, b) => (b.trashedAt ?? "").localeCompare(a.trashedAt ?? ""));
  document.getElementById("trash-count").textContent =
    jobs.length === 1 ? "1 job" : `${jobs.length} jobs`;
  document.getElementById("empty-trash").hidden = !jobs.length;
  if (jobs.length) {
    grid.replaceChildren(...jobs.map(renderCard));
  } else {
    const empty = emptyTemplate.content.firstElementChild.cloneNode(true);
    empty.querySelector(".empty__title").textContent = "Trash is empty";
    empty.querySelector(".empty__body").textContent = "Jobs you remove with ✕ show up here, so you can bring them back.";
    grid.replaceChildren(empty);
  }
}

function renderTrashButton() {
  trashCount.hidden = !trashedJobs.length;
  trashCount.textContent = String(trashedJobs.length);
  trashButton.setAttribute("aria-pressed", String(inTrash));
  trashButton.setAttribute("aria-label", inTrash ? "Back to Saved Jobs" : `Trash (${trashedJobs.length})`);
  trashButton.title = inTrash ? "Back to Saved Jobs" : "Trash";
}

function showTrash(open) {
  inTrash = open;
  history.replaceState(null, "", open ? "#trash" : location.pathname + location.search);
  renderTrashButton();
  render();
  window.scrollTo({ top: 0 });
}

trashButton.addEventListener("click", () => showTrash(!inTrash));
document.getElementById("trash-back").addEventListener("click", () => showTrash(false));
document.getElementById("empty-trash").addEventListener("click", async () => {
  const n = trashedJobs.length;
  if (!n || !confirm(`Delete ${n === 1 ? "this job" : `all ${n} jobs`} in the trash forever? This can’t be undone.`)) return;
  if (await deleteForever([...trashedJobs])) {
    renderTrashButton();
    render();
  }
});

// "4 to apply · 2 applied" above the filters. Clicking one shows just those;
// clicking it again shows everything.
const progress = document.getElementById("progress");
const progressButtons = [...progress.querySelectorAll(".progress__count")];

function renderProgress() {
  const applied = savedJobs.filter((job) => job.status === "applied").length;
  const counts = { saved: savedJobs.length - applied, applied };
  progress.hidden = !savedJobs.length;
  for (const button of progressButtons) {
    const status = button.dataset.status;
    button.textContent = `${counts[status]} ${status === "saved" ? "to apply" : "applied"}`;
    button.setAttribute("aria-pressed", String(filters.status === status));
  }
}

for (const button of progressButtons) {
  button.addEventListener("click", () => {
    filters.status = filters.status === button.dataset.status ? "" : button.dataset.status;
    saveFilters();
    syncControls();
    render();
  });
}

// ---------- Type dropdown: Full-Time / Internship / Any ----------

const typeSelect = document.getElementById("type");

function syncFilter() {
  typeSelect.value = typeFilter;
  typeSelect.classList.toggle("is-on", typeFilter !== "Any");
}

typeSelect.addEventListener("change", () => {
  typeFilter = typeSelect.value;
  try {
    localStorage.setItem(FILTER_KEY, typeFilter);
  } catch {}
  syncFilter();
  render();
});


// Info: the description is hidden on the card; Info shows it over the card.
function setUpInfo(card, job) {
  const button = card.querySelector(".card__info-button");
  const about = card.querySelector(".card__about:not(.card__people)");
  const close = about.querySelector(".card__about-close");
  const text = (job.description ?? "").trim();
  button.setAttribute("aria-label", `Show the description for ${job.title}`);
  card.querySelector(".card__about-title").textContent = job.title ?? "";
  card.querySelector(".card__about-text").textContent = text || "This job site didn’t include a description.";

  const show = (open) => {
    about.hidden = !open;
    card.classList.toggle("is-showing-info", open);
    button.setAttribute("aria-expanded", String(open));
    (open ? close : button).focus();
  };
  button.addEventListener("click", () => show(true));
  close.addEventListener("click", () => show(false));
  about.addEventListener("keydown", (event) => {
    if (event.key === "Escape") show(false);
  });
}

// ---------- People to reach out to (LinkedIn searches; nothing is looked up here) ----------


function linkedInPeople(keywords) {
  return `https://www.linkedin.com/search/results/people/?${new URLSearchParams({ keywords })}`;
}

// Suggested on LinkedIn: each reads like a contact (who, why, link).
function peopleLinks(job) {
  const company = (job.company ?? "").trim();
  const field = (job.field ?? "").trim();
  const links = [
    {
      who: `Recruiters at ${company}`,
      why: "They hire for roles like this one",
      url: linkedInPeople(`recruiter ${company}`)
    }
  ];
  if (field) {
    links.push({
      who: `${field} people at ${company}`,
      why: "Ask what the team and the work are like",
      url: linkedInPeople(`${field} ${company}`)
    });
  }
  links.push(
    school
      ? {
          who: `${school} alumni at ${company}`,
          why: "A shared school makes an easy first message",
          url: linkedInPeople(`${company} ${school}`)
        }
      : { who: "Alumni from your school", why: "Add your school in the quiz to see this" }
  );
  links.push({ who: `Everyone at ${company}`, why: "Browse the whole company", url: linkedInPeople(company) });
  return links;
}

// Saved contacts, by job id. In ?demo they live only in memory.
const contactsByJob = new Map();
const SAMPLE_CONTACTS = [
  {
    id: "sample-contact-1",
    job_id: "sample-garmin-ui-designer-1",
    name: "Jordan Lee",
    title: "UX Design Lead",
    url: "https://www.linkedin.com/in/example"
  }
];

async function loadContacts() {
  const rows = DEMO
    ? SAMPLE_CONTACTS
    : ((await supabase.from("contacts").select("id, job_id, name, title, url").order("created_at")).data ?? []);
  for (const row of rows) {
    if (!contactsByJob.has(row.job_id)) contactsByJob.set(row.job_id, []);
    contactsByJob.get(row.job_id).push(row);
  }
}

async function addContact(jobId, contact) {
  let row = { ...contact, id: `local-${Date.now()}`, job_id: jobId };
  if (!DEMO) {
    const { data, error } = await supabase
      .from("contacts")
      .insert({ job_id: jobId, ...contact })
      .select("id, job_id, name, title, url")
      .single();
    if (error) return null;
    row = data;
  }
  if (!contactsByJob.has(jobId)) contactsByJob.set(jobId, []);
  contactsByJob.get(jobId).push(row);
  return row;
}

async function removeContact(jobId, contact) {
  if (!DEMO) {
    const { error } = await supabase.from("contacts").delete().eq("id", contact.id);
    if (error) return false;
  }
  contactsByJob.set(jobId, (contactsByJob.get(jobId) ?? []).filter((c) => c !== contact));
  return true;
}

// "linkedin.com/in/jane" → "https://linkedin.com/in/jane"; anything else that
// isn't a web link is dropped.
function cleanUrl(url) {
  const trimmed = url.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  try {
    const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    // a real web address: http(s) and a host with a dot, like linkedin.com
    const ok = /^https?:$/.test(parsed.protocol) && /^[^.]+\.[^.]/.test(parsed.hostname);
    return ok ? parsed.href : null;
  } catch {
    return null;
  }
}

function setUpPeople(card, job) {
  const button = card.querySelector(".card__people-button");
  const count = button.querySelector(".card__people-count");
  const panel = card.querySelector(".card__people");
  const close = panel.querySelector(".card__about-close");
  const contactList = panel.querySelector(".contacts");
  const searchList = panel.querySelector(".people");
  const addButton = panel.querySelector(".people__add");
  const form = panel.querySelector(".contact-form");
  const formStatus = form.querySelector(".contact-form__status");
  button.setAttribute("aria-label", `People to reach out to at ${job.company}`);
  if (!job.company) {
    button.hidden = true;
    return;
  }
  panel.querySelector(".card__about-title").textContent = `People at ${job.company}`;

  // the little number on the person icon
  const showCount = () => {
    const n = (contactsByJob.get(job.id) ?? []).length;
    count.hidden = !n;
    count.textContent = String(n);
  };

  const fillContacts = () => {
    const contacts = contactsByJob.get(job.id) ?? [];
    contactList.replaceChildren(
      ...contacts.map((contact) => {
        const li = document.createElement("li");
        li.className = "contact";
        const text = document.createElement("div");
        text.className = "contact__text";
        text.append(Object.assign(document.createElement("strong"), { textContent: contact.name }));
        text.append(
          Object.assign(document.createElement("span"), {
            textContent: [contact.title, job.company].filter(Boolean).join(" · ")
          })
        );
        if (contact.url) {
          text.append(
            Object.assign(document.createElement("a"), {
              className: "people__link",
              href: contact.url,
              target: "_blank",
              rel: "noopener",
              textContent: contact.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")
            })
          );
        }
        const remove = Object.assign(document.createElement("button"), {
          className: "contact__remove",
          type: "button",
          textContent: "×",
          title: "Remove contact"
        });
        remove.setAttribute("aria-label", `Remove ${contact.name}`);
        remove.addEventListener("click", async () => {
          if (await removeContact(job.id, contact)) {
            fillContacts();
            showCount();
          }
        });
        li.append(text, remove);
        return li;
      })
    );
  };

  const fillSearches = () => {
    searchList.replaceChildren(
      ...peopleLinks(job).map((item) => {
        const li = document.createElement("li");
        li.className = item.url ? "contact contact--suggested" : "contact contact--suggested is-missing";
        const text = document.createElement("div");
        text.className = "contact__text";
        text.append(Object.assign(document.createElement("strong"), { textContent: item.who }));
        text.append(Object.assign(document.createElement("span"), { textContent: item.why }));
        if (item.url) {
          text.append(
            Object.assign(document.createElement("a"), {
              className: "people__link",
              href: item.url,
              target: "_blank",
              rel: "noopener",
              textContent: "Search on LinkedIn"
            })
          );
        }
        li.append(text);
        return li;
      })
    );
  };

  const showForm = (open) => {
    form.hidden = !open;
    addButton.hidden = open;
    formStatus.textContent = "";
    if (open) form.elements.name.focus();
    else form.reset();
  };

  addButton.addEventListener("click", () => showForm(true));
  form.querySelector(".contact-form__cancel").addEventListener("click", () => {
    showForm(false);
    addButton.focus();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = form.elements.name.value.trim();
    if (!name) return;
    const rawUrl = form.elements.url.value;
    const url = cleanUrl(rawUrl);
    if (rawUrl.trim() && !url) {
      formStatus.textContent = "That link doesn’t look right.";
      return;
    }
    formStatus.textContent = "Saving…";
    const saved = await addContact(job.id, { name, title: form.elements.title.value.trim() || null, url });
    if (!saved) {
      formStatus.textContent = "Couldn’t save. Try again.";
      return;
    }
    showForm(false);
    fillContacts();
    showCount();
    addButton.focus();
  });

  const show = (open) => {
    if (open) {
      fillContacts();
      fillSearches();
    } else {
      showForm(false);
    }
    panel.hidden = !open;
    card.classList.toggle("is-showing-info", open);
    button.setAttribute("aria-expanded", String(open));
    (open ? close : button).focus();
  };
  button.addEventListener("click", () => show(true));
  close.addEventListener("click", () => show(false));
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") show(false);
  });

  showCount();
}

async function loadSchool() {
  if (DEMO) return "University of Kansas";
  const { data, error } = await supabase.from("profiles").select("school").maybeSingle();
  return error ? "" : data?.school ?? "";
}

// ---------- + : add a job from a link ----------
// The website can't open other sites to read a job page, so the card's title
// and company are worked out from the link itself (most job links include them).

const SITE_NAMES = {
  "linkedin.com": "LinkedIn",
  "indeed.com": "Indeed",
  "glassdoor.com": "Glassdoor",
  "handshake.com": "Handshake",
  "joinhandshake.com": "Handshake",
  "ziprecruiter.com": "ZipRecruiter",
  "monster.com": "Monster",
  "wellfound.com": "Wellfound"
};
const FILLER = /^(jobs?|careers?|career-site|view|apply|details?|position|posting|opening|en|en-us|us|search|external|o|p|j|r)$/i;

function titleCase(text) {
  const small = /^(a|an|and|at|for|in|of|on|or|the|to)$/i;
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((w, i) => {
      if (/^(ux|ui|qa|hr|it|ai|ml|ios|seo|vp)$/i.test(w)) return w.toUpperCase();
      if (i > 0 && small.test(w)) return w.toLowerCase();
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    })
    .join(" ");
}

function fromSlug(part) {
  let text = part;
  try {
    text = decodeURIComponent(part);
  } catch {}
  return text
    .replace(/[-_+]+/g, " ")
    .replace(/\b\w*\d\w*\b/g, " ") // ids like 3812345678 or R0012345
    .replace(/\s+/g, " ")
    .trim();
}

// words that show a piece of the link is a job title
const JOB_WORDS =
  /\b(designer|engineer|developer|manager|intern|internship|analyst|specialist|assistant|coordinator|associate|lead|director|scientist|researcher|nurse|technician|representative|consultant|writer|editor|teacher|accountant|architect|administrator|officer|strategist|producer|artist|planner|advisor|recruiter|marketer|marketing|sales|support|design)\b/i;

export function jobFromLink(rawUrl) {
  const url = new URL(rawUrl);
  const host = url.hostname.replace(/^www\./, "");
  const parts = url.pathname.split("/").filter(Boolean);
  const site = Object.entries(SITE_NAMES).find(([domain]) => host === domain || host.endsWith(`.${domain}`))?.[1];

  // company: from the application site's address, or the company's own domain
  let company = "";
  if (/greenhouse\.io$|lever\.co$|ashbyhq\.com$|smartrecruiters\.com$|workable\.com$/.test(host)) {
    company = parts[0] === "embed" ? url.searchParams.get("for") ?? "" : parts[0] ?? "";
  } else if (/myworkdayjobs\.com$/.test(host)) {
    company = host.split(".")[0];
  } else if (!site) {
    const labels = host.split(".");
    company = labels.length > 1 ? labels[labels.length - 2] : labels[0];
  }

  // title: the most word-like piece of the path ("ux-designer-at-garmin-3812")
  // (a piece counts if it has a job word like "designer", or at least two words)
  let title = "";
  const score = (p) => (JOB_WORDS.test(p) ? 10 : 0) + p.split(" ").length;
  const words = parts
    .map(fromSlug)
    .filter((p) => /[a-z]{2,}/i.test(p) && !FILLER.test(p) && p.toLowerCase() !== company.toLowerCase())
    .filter((p) => JOB_WORDS.test(p) || p.split(" ").length >= 2);
  if (words.length) title = words.sort((a, b) => score(b) - score(a))[0];
  const at = title.match(/^(.*?)\s+at\s+(.+)$/i); // "ux designer at garmin"
  if (at) {
    title = at[1];
    if (!company) company = at[2];
  }

  return {
    title: title ? titleCase(title) : "Saved Job",
    company: company ? titleCase(fromSlug(company)) : site ?? host,
    source: site ?? host
  };
}

const addButton = document.getElementById("add-job-button");
const addPanel = document.getElementById("add-job-panel");
const addInput = document.getElementById("add-job-url");
const addStatus = document.getElementById("add-job-status");

function showAddPanel(open) {
  if (open) showNotifications(false);
  addPanel.hidden = !open;
  addButton.setAttribute("aria-expanded", String(open));
  addButton.classList.toggle("is-open", open);
  if (open) {
    addStatus.textContent = "";
    addInput.focus();
  }
}

addButton.addEventListener("click", () => showAddPanel(addPanel.hidden));
addPanel.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    showAddPanel(false);
    addButton.focus();
  }
});
document.addEventListener("click", (event) => {
  if (!addPanel.hidden && !event.target.closest(".add-job")) showAddPanel(false);
});

addPanel.addEventListener("submit", async (event) => {
  event.preventDefault();
  const typed = addInput.value.trim();
  const href = cleanUrl(typed);
  if (!href) {
    addStatus.textContent = "That doesn’t look like a link. Copy it from your browser’s address bar.";
    return;
  }
  if (savedJobs.some((job) => job.url === href)) {
    addStatus.textContent = "That job is already on your list.";
    return;
  }
  const guess = jobFromLink(href);

  // With the extension: it reads the job's page, scores it with your quiz and
  // saves it. Without it (or if the page can't be read): a card from the link.
  addStatus.textContent = "Reading the job page…";
  const viaExtension = await askExtensionToAdd(href, guess);
  if (viaExtension?.ok) {
    const all = await loadSaved();
    savedJobs = all.filter((j) => !j.trashedAt);
    trashedJobs = all.filter((j) => j.trashedAt);
    if (DEMO) savedJobs.push({ ...viaExtension.job, status: "saved", savedAt: new Date().toISOString() });
    finishAdding(viaExtension.job.id);
    if (viaExtension.from !== "posting") notify("Added. That page didn’t list every detail, so some tags say “not listed.”");
    return;
  }
  if (viaExtension?.error === "needs-permission") {
    addStatus.textContent = "Click Allow in the tab that just opened, then press Add again.";
    return;
  }
  const reason = {
    "signed-out": "Sign in to the extension to fill in the details and match %.",
    unreadable: "That site doesn’t let us read the job page, so the details come from the link.",
    "save-failed": "",
    failed: ""
  }[viaExtension?.error];

  const job = {
    id: `added-${Date.now().toString(36)}`,
    title: guess.title,
    company: guess.company,
    location: null,
    type: null,
    field: null,
    setting: null,
    pay: null,
    description: "",
    url: href,
    source: guess.source,
    postedAt: null,
    match: null,
    fits: {},
    added: true
  };

  addStatus.textContent = "Adding…";
  if (!DEMO) {
    const { data, error } = await supabase
      .from("saved_jobs")
      .insert({ job_id: job.id, job })
      .select("id, saved_at")
      .single();
    if (error) {
      addStatus.textContent = "Couldn’t add it. Try again.";
      return;
    }
    job.rowId = data.id;
    job.savedAt = data.saved_at;
  } else {
    job.savedAt = new Date().toISOString();
  }
  job.status = "saved";
  savedJobs.push(job);
  finishAdding(job.id);
  if (reason) notify(`Added from the link. ${reason}`);
  else if (viaExtension === null) notify("Added from the link. With the New Openings extension, added jobs get their full details and a match %.");
});

function finishAdding(jobId) {
  addInput.value = "";
  showAddPanel(false);
  syncControls();
  render();
  const card = [...grid.querySelectorAll(".card")].find((c) => c.dataset.jobId === jobId);
  card?.scrollIntoView({ behavior: "smooth", block: "center" });
  card?.classList.add("is-new");
}

// Sends the link to the extension (lib/site-bridge.js) and waits for its answer.
// Resolves null when the extension isn't installed or doesn't answer in time.
function askExtensionToAdd(url, guess) {
  if (document.documentElement.dataset.extension !== "installed") return Promise.resolve(null);
  const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      window.removeEventListener("message", onAnswer);
      resolve(null);
    }, 25000);
    function onAnswer(event) {
      const data = event.data ?? {};
      if (event.source !== window || data.source !== "new-openings-extension" || data.requestId !== requestId) return;
      clearTimeout(timer);
      window.removeEventListener("message", onAnswer);
      resolve(data.result ?? null);
    }
    window.addEventListener("message", onAnswer);
    window.postMessage({ source: "new-openings-site", type: "add-job-link", url, guess, requestId }, location.origin);
  });
}

// ---------- Notifications (bell, top right): removed postings now; email replies later ----------

const notifyButton = document.getElementById("notify-button");
const notifyPanel = document.getElementById("notify-panel");
const notifyList = document.getElementById("notify-list");
const notifyCount = document.getElementById("notify-count");
const SEEN_KEY = "notificationsSeenAt";

function seenAt() {
  try {
    return localStorage.getItem(SEEN_KEY) ?? "";
  } catch {
    return "";
  }
}

const shortDate = (iso) =>
  new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });

// Newest first. Each: { kind, text, at, job }
function notifications() {
  const removed = savedJobs
    .filter((job) => job.removedAt && job.status !== "applied")
    .map((job) => ({
      kind: "Removed",
      tone: "red",
      text: `${job.title ?? "A saved job"}${job.company ? ` at ${job.company}` : ""} was taken down`,
      at: job.removedAt,
      job
    }));
  const replies = savedJobs
    .filter((job) => job.status === "applied" && UPDATE_LABELS[job.emailUpdate] && job.emailUpdateAt)
    .map((job) => ({
      kind: UPDATE_LABELS[job.emailUpdate].pill,
      tone: "yellow",
      text: `${UPDATE_LABELS[job.emailUpdate].text(job.company ?? "A company")} (${job.title ?? "saved job"})`,
      at: job.emailUpdateAt,
      job
    }));
  return [...removed, ...replies].sort((a, b) => b.at.localeCompare(a.at));
}

function renderNotifications() {
  const items = notifications();
  const seen = seenAt();
  const fresh = items.filter((item) => item.at > seen).length;
  notifyCount.hidden = !fresh;
  notifyCount.textContent = String(fresh);
  notifyButton.setAttribute("aria-label", fresh ? `Notifications, ${fresh} new` : "Notifications");
  document.getElementById("notify-empty").hidden = items.length > 0;

  notifyList.replaceChildren(
    ...items.map((item) => {
      const li = document.createElement("li");
      const button = Object.assign(document.createElement("button"), { type: "button", className: "notify__item" });
      button.classList.toggle("is-new", item.at > seen);
      const kind = Object.assign(document.createElement("span"), {
        className: `notify__kind notify__kind--${item.tone}`,
        textContent: item.kind
      });
      const text = Object.assign(document.createElement("span"), { className: "notify__text", textContent: item.text });
      const when = Object.assign(document.createElement("span"), { className: "notify__when", textContent: shortDate(item.at) });
      button.append(kind, text, when);
      button.addEventListener("click", () => showJob(item.job));
      li.append(button);
      return li;
    })
  );
}

// Scrolls to the job's card (clearing filters that hide it) and makes it glow.
function showJob(job) {
  showNotifications(false);
  if (inTrash) {
    inTrash = false;
    history.replaceState(null, "", location.pathname + location.search);
  }
  let card = [...grid.querySelectorAll(".card")].find((c) => c.dataset.jobId === (job.id ?? ""));
  if (!card) {
    Object.assign(filters, { status: "", setting: "", field: "", location: "", meetsPay: false });
    saveFilters();
    syncControls();
    typeSelect.value = "Any";
    typeSelect.dispatchEvent(new Event("change")); // clears the Type filter and re-renders
    render();
    card = [...grid.querySelectorAll(".card")].find((c) => c.dataset.jobId === (job.id ?? ""));
  }
  if (!card) return;
  card.scrollIntoView({ behavior: "smooth", block: "center" });
  card.classList.remove("is-flash");
  void card.offsetWidth;
  card.classList.add("is-flash");
}

function showNotifications(open) {
  notifyPanel.hidden = !open;
  notifyButton.setAttribute("aria-expanded", String(open));
  if (open) {
    renderGmailRow();
    showAddPanel(false);
    renderNotifications(); // shows what's new with a dot…
    try {
      localStorage.setItem(SEEN_KEY, new Date().toISOString()); // …then counts it as seen
    } catch {}
    notifyCount.hidden = true;
  }
}

notifyButton.addEventListener("click", () => showNotifications(notifyPanel.hidden));
notifyPanel.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    showNotifications(false);
    notifyButton.focus();
  }
});
document.addEventListener("click", (event) => {
  if (!notifyPanel.hidden && !event.target.closest(".notify")) showNotifications(false);
});

// ---------- Gmail: look for replies from companies you applied to ----------

const gmailRow = document.getElementById("notify-gmail");
const gmailButton = document.getElementById("gmail-check");
const gmailStatus = document.getElementById("gmail-status");
let userEmail = "";
let checkingGmail = false;
let extensionStatus = null; // the extension's Gmail status when it's the one checking

const gmailOn = () => gmailReady && (Boolean(extensionStatus?.connected) || isConnected());

// The line at the bottom of the bell's dropdown: a note, or "Check Gmail".
function renderGmailRow() {
  const note = document.getElementById("notify-note");
  note.hidden = gmailOn();
  gmailRow.hidden = !gmailOn();
  if (!gmailReady) {
    note.textContent = "Replies from companies (calls, interviews) will show up here once Gmail is connected.";
  } else if (!isConnected()) {
    note.replaceChildren(
      "Connect Gmail in ",
      Object.assign(document.createElement("a"), { href: "settings.html", textContent: "Settings" }),
      " to see replies from companies here (calls, interviews)."
    );
  }
  const checked = extensionStatus?.connected ? extensionStatus.checkedAt : lastChecked();
  gmailStatus.textContent = checkingGmail
    ? "Checking your email…"
    : checked
      ? `Email checked ${new Date(checked).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`
      : "";
  gmailButton.disabled = checkingGmail;
}

async function checkGmail(token) {
  if (checkingGmail) return;
  checkingGmail = true;
  renderGmailRow();
  try {
    const found = await findUpdates(savedJobs, token);
    let changed = false;
    for (const update of found) {
      const job = update.job;
      const same = job.emailUpdate === update.kind && job.emailThread === update.thread;
      // an interview outranks a call; a later email only replaces one of the same kind
      const rank = { call: 1, interview: 2 };
      const before = rank[job.emailUpdate] ?? 0;
      const better = rank[update.kind] > before || (rank[update.kind] === before && update.at > (job.emailUpdateAt ?? ""));
      if (!same && better && (await saveEmailUpdate(job, update))) changed = true;
    }
    if (changed) render();
  } catch (error) {
    gmailStatus.textContent = error.message === "expired" ? "Press Check Gmail to reconnect." : "Couldn’t check your email. Try again.";
    checkingGmail = false;
    gmailButton.disabled = false;
    return;
  }
  checkingGmail = false;
  renderGmailRow();
}

// Check Gmail now. With the extension connected, the extension checks and the
// list reloads; otherwise this page checks (a click, so Google's pop-up is
// allowed when the token has run out).
gmailButton.addEventListener("click", async () => {
  if (extensionStatus?.connected) {
    checkingGmail = true;
    renderGmailRow();
    const result = await askExtension("gmail-check", {}, 120000);
    checkingGmail = false;
    extensionStatus = (await extensionGmail()) ?? extensionStatus;
    if (result?.error === "reconnect") gmailStatus.textContent = "Reconnect Gmail in Settings.";
    else {
      const all = await loadSaved();
      savedJobs = all.filter((j) => !j.trashedAt);
      trashedJobs = all.filter((j) => j.trashedAt);
      render();
      renderGmailRow();
    }
    return;
  }
  let token = savedToken();
  if (!token) {
    try {
      token = await connect(userEmail);
    } catch (error) {
      if (error.message !== "closed") gmailStatus.textContent = error.message;
      return;
    }
  }
  checkGmail(token);
});

// On opening Saved Jobs: check by itself if this browser still has a token and
// the last check was over an hour ago.
async function autoCheckGmail() {
  extensionStatus = await extensionGmail();
  if (extensionStatus?.connected) return; // the extension checks every 3 hours by itself
  const token = gmailReady && isConnected() ? savedToken() : null;
  if (token && Date.now() - lastChecked() > 3600000) checkGmail(token);
}

// ---------- Card size: three across, each card the same design scaled up to fill the row ----------

// Cards are laid out at 316 × 212 (25 px apart) and zoomed as a whole, so
// everything inside keeps its exact proportions. The row of cards ends where the
// filter dropdowns end (the right edge of "Meets My Pay"). Fewer columns on narrow windows.
function fitCards() {
  const left = grid.getBoundingClientRect().left;
  const filterEdge = Math.max(0, ...[...document.querySelectorAll(".filters > .filter")].map((f) => f.getBoundingClientRect().right));
  const width = Math.min(grid.clientWidth, filterEdge > left ? filterEdge - left : grid.clientWidth);
  if (!width) return;
  const columns = width >= 900 ? 3 : width >= 600 ? 2 : 1;
  const scale = width / (columns * 316 + (columns - 1) * 25);
  grid.style.setProperty("--card-columns", columns);
  grid.style.setProperty("--card-scale", scale.toFixed(4));
  // the + and bell buttons (top right) end where the cards end
  const cardsRight = grid.getBoundingClientRect().left + scale * (columns * 316 + (columns - 1) * 25);
  const brand = document.querySelector(".brand");
  const brandRight = brand.getBoundingClientRect().right - parseFloat(getComputedStyle(brand).paddingRight);
  document.getElementById("brand-actions").style.marginRight = `${Math.max(0, brandRight - cardsRight)}px`;
}
const cardSizer = new ResizeObserver(fitCards);
cardSizer.observe(grid);
document.querySelectorAll(".filters > .filter").forEach((f) => cardSizer.observe(f));
fitCards();

// ---------- Start (kept last, so everything above is ready): check sign-in, then load the list ----------

syncFilter();

let signedIn = false;
if (!DEMO) {
  const { data } = await supabase.auth.getSession();
  signedIn = Boolean(data.session);
  if (!signedIn) {
    location.replace("signin.html");
  } else {
    document.getElementById("account").hidden = false;
    document.getElementById("account-name").textContent = displayName(data.session.user);
    userEmail = data.session.user.email ?? "";
    document.getElementById("sign-out").addEventListener("click", async () => {
      await supabase.auth.signOut();
      location.replace("signin.html");
    });
  }
}

if (DEMO || signedIn) {
  [school] = await Promise.all([loadSchool(), loadContacts()]);
  const all = await loadSaved();
  savedJobs = all.filter((job) => !job.trashedAt);
  trashedJobs = all.filter((job) => job.trashedAt);
  renderTrashButton();
  syncControls();
  render();
}
