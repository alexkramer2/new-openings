// Cover Letter page: write one letter with blanks ([Company], [Job Title],
// [Date]), save it to the account, then fill the blanks in for a job and copy
// or download the finished letter.
//   ?demo – sample letter and jobs, no sign-in, saves only in this browser
//
// Saved in Supabase table public.cover_letters (one row per person; see
// supabase/03-cover-letters.sql). If that table isn't set up yet, the letter
// is kept in this browser instead so nothing is lost.
import { supabase, displayName } from "./supabase-client.js";
import { SAMPLE_SAVED_JOBS } from "./sample-saved.js";

const DEMO = new URLSearchParams(location.search).has("demo");
const DRAFT_KEY = "coverLetterDraft"; // what's in the box, saved or not
const SAVED_KEY = "coverLetterSaved"; // the last saved version, if the account can't hold it

const SAMPLE_LETTER = `[Date]

Dear [Company] Hiring Team,

I’m excited to apply for the [Job Title] position at [Company]. I’m a senior studying interaction design, and I love turning messy problems into clear, friendly experiences.

[Write a sentence or two about why this company in particular.]

In school and in my own projects I’ve designed and prototyped apps from research through polished Figma screens. I’d bring that same care to the team at [Company].

Thank you for your time. I’d love to talk more about the [Job Title] role.

Sincerely,
Your Name`;

const text = document.getElementById("letter-text");
const saveButton = document.getElementById("save-letter");
const saveStatus = document.getElementById("save-status");
const jobPick = document.getElementById("job-pick");
const company = document.getElementById("fill-company");
const title = document.getElementById("fill-title");
const preview = document.getElementById("preview");
const useStatus = document.getElementById("use-status");

let user = null;
let jobs = [];
let savedBody = "";

// ---------- Filling in the blanks ----------

function today() {
  return new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

const BLANKS = {
  company: /\[company( name)?\]/gi,
  title: /\[(job title|position|role)\]/gi,
  date: /\[date\]/gi
};

function filledLetter() {
  return text.value
    .replace(BLANKS.company, company.value.trim() || "[Company]")
    .replace(BLANKS.title, title.value.trim() || "[Job Title]")
    .replace(BLANKS.date, today());
}

// The preview highlights what was filled in (green) and blanks still left (gray).
function renderPreview() {
  const body = text.value;
  if (!body.trim()) {
    preview.replaceChildren(Object.assign(document.createElement("p"), {
      className: "letter__empty",
      textContent: "Your finished letter shows up here."
    }));
    return;
  }
  const parts = body.split(/(\[[^\]\n]{1,160}\])/g);
  const nodes = parts.map((part) => {
    if (!/^\[.*\]$/.test(part)) return document.createTextNode(part);
    let value = null;
    if (new RegExp(BLANKS.company.source, "i").test(part)) value = company.value.trim();
    else if (new RegExp(BLANKS.title.source, "i").test(part)) value = title.value.trim();
    else if (new RegExp(BLANKS.date.source, "i").test(part)) value = today();
    const mark = document.createElement("mark");
    mark.className = value ? "is-filled" : "is-open";
    mark.textContent = value || part;
    return mark;
  });
  preview.replaceChildren(...nodes);
}

// Any other [bracket] the person wrote (like "[why this company]") still needs them.
function openBlanks() {
  return [...new Set((filledLetter().match(/\[[^\]\n]{1,160}\]/g) ?? []))];
}

// ---------- Writing ----------

for (const button of document.querySelectorAll(".letter__blank")) {
  button.addEventListener("click", () => {
    const blank = button.dataset.blank;
    const { selectionStart: start, selectionEnd: end, value } = text;
    text.value = value.slice(0, start) + blank + value.slice(end);
    text.focus();
    text.setSelectionRange(start + blank.length, start + blank.length);
    onEdit();
  });
}

function onEdit() {
  const changed = text.value !== savedBody;
  saveButton.disabled = !changed;
  saveStatus.textContent = changed ? "Not saved yet" : saveStatus.textContent;
  try {
    localStorage.setItem(DRAFT_KEY, text.value); // a draft, in case the page closes
  } catch {}
  renderPreview();
}

text.addEventListener("input", onEdit);

// Leaving with unsaved changes asks first.
window.addEventListener("beforeunload", (event) => {
  if (text.value !== savedBody) event.preventDefault();
});

// ---------- Saving ----------

async function loadLetter() {
  if (DEMO || !user) return null;
  const { data, error } = await supabase.from("cover_letters").select("body, updated_at").maybeSingle();
  if (error) return null;
  return data;
}

async function saveLetter() {
  saveButton.disabled = true;
  saveStatus.textContent = "Saving…";
  let savedOnline = false;
  if (!DEMO && user) {
    const { error } = await supabase
      .from("cover_letters")
      .upsert({ user_id: user.id, body: text.value, updated_at: new Date().toISOString() });
    savedOnline = !error;
  }
  try {
    localStorage.setItem(SAVED_KEY, text.value);
    localStorage.setItem(DRAFT_KEY, text.value);
  } catch {}
  savedBody = text.value;
  saveStatus.textContent = savedOnline
    ? "Saved to your account"
    : DEMO
      ? "Saved (demo: this browser only)"
      : "Saved on this computer (account saving isn’t set up yet)";
}

saveButton.addEventListener("click", saveLetter);

// Cmd/Ctrl + S saves too.
document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    if (!saveButton.disabled) saveLetter();
  }
});

// ---------- Using it for a job ----------

async function loadJobs() {
  if (DEMO) return SAMPLE_SAVED_JOBS;
  const { data, error } = await supabase.from("saved_jobs").select("job").order("saved_at", { ascending: false });
  return error ? [] : data.map((row) => row.job);
}

function fillJobs() {
  for (const [i, job] of jobs.entries()) {
    jobPick.append(new Option(`${job.title} · ${job.company}`, String(i)));
  }
  jobPick.disabled = !jobs.length;
  if (!jobs.length) jobPick.options[0].textContent = "No saved jobs yet";
}

jobPick.addEventListener("change", () => {
  const job = jobs[Number(jobPick.value)];
  company.value = job?.company ?? "";
  title.value = job?.title ?? "";
  jobPick.classList.toggle("is-on", Boolean(job));
  renderPreview();
});

for (const input of [company, title]) input.addEventListener("input", renderPreview);

function readyToUse() {
  const left = openBlanks();
  if (!text.value.trim()) {
    useStatus.textContent = "Write your letter first.";
    return false;
  }
  useStatus.textContent = left.length ? `Still to fill in: ${left.join(", ")}` : "";
  return true;
}

document.getElementById("copy-letter").addEventListener("click", async () => {
  if (!readyToUse()) return;
  const note = useStatus.textContent;
  try {
    await navigator.clipboard.writeText(filledLetter());
    useStatus.textContent = note ? `Copied. ${note}` : "Copied. Paste it into your application.";
  } catch {
    useStatus.textContent = "Couldn’t copy. Select the letter below and copy it instead.";
  }
});

document.getElementById("download-letter").addEventListener("click", () => {
  if (!readyToUse()) return;
  const name = (company.value.trim() || "Cover Letter").replace(/[^\w -]+/g, "").trim();
  const file = new Blob([filledLetter()], { type: "text/plain" });
  const link = Object.assign(document.createElement("a"), {
    href: URL.createObjectURL(file),
    download: `${name} Cover Letter.txt`
  });
  link.click();
  URL.revokeObjectURL(link.href);
});

// ---------- Start ----------

if (!DEMO) {
  const { data } = await supabase.auth.getSession();
  if (!data.session) {
    location.replace("signin.html");
  } else {
    user = data.session.user;
    document.getElementById("account").hidden = false;
    document.getElementById("account-name").textContent = displayName(user);
    document.getElementById("sign-out").addEventListener("click", async () => {
      await supabase.auth.signOut();
      location.replace("signin.html");
    });
  }
}

if (DEMO || user) {
  let draft = null;
  let localSaved = null;
  try {
    draft = localStorage.getItem(DRAFT_KEY);
    localSaved = localStorage.getItem(SAVED_KEY);
  } catch {}
  const online = await loadLetter();
  savedBody = online?.body ?? localSaved ?? "";
  // Unsaved changes from last time come back too (Save is then available).
  text.value = draft ?? (savedBody || (DEMO ? SAMPLE_LETTER : ""));
  if (!savedBody) {
    text.placeholder =
      "Dear [Company] Hiring Team,\n\nI’m excited to apply for the [Job Title] position…";
  }
  saveStatus.textContent = online ? "Saved to your account" : savedBody ? "Saved on this computer" : "";
  saveButton.disabled = text.value === savedBody;

  jobs = await loadJobs();
  fillJobs();
  renderPreview();
}
