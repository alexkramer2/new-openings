// Uploads page: the tabs (Cover Letter / Resume / Link to Portfolio), plus the
// Resume and Portfolio tabs. The Cover Letter tab is js/cover-letter.js.
//
// For now the resume's file NAME and the portfolio link are kept in this
// browser (localStorage key "uploads", the same one the old Uploads page used).

const STORE_KEY = "uploads";

let saved = {};
try {
  saved = JSON.parse(localStorage.getItem(STORE_KEY)) ?? {};
} catch {}

function remember() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(saved));
  } catch {}
}

// ---------- Tabs (the open tab is in the address, e.g. uploads.html#resume) ----------

const tabs = [...document.querySelectorAll(".tabs__tab")];

function openTab(name, { focus = false } = {}) {
  const tab = tabs.find((t) => t.dataset.tab === name) ?? tabs[0];
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute("aria-selected", String(on));
    t.tabIndex = on ? 0 : -1;
    document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
  }
  if (focus) tab.focus();
  history.replaceState(null, "", tab === tabs[0] ? location.pathname + location.search : `#${tab.dataset.tab}`);
}

for (const tab of tabs) tab.addEventListener("click", () => openTab(tab.dataset.tab));

// Arrow keys move between tabs.
document.querySelector(".tabs").addEventListener("keydown", (event) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!step) return;
  event.preventDefault();
  const i = tabs.findIndex((t) => t.getAttribute("aria-selected") === "true");
  openTab(tabs[(i + step + tabs.length) % tabs.length].dataset.tab, { focus: true });
});

openTab(location.hash.slice(1) || "letter");

// ---------- Resume ----------

const drop = document.getElementById("resume-drop");
const resumeInput = document.getElementById("resume-input");
const resumeRemove = document.getElementById("resume-remove");
const resumeStatus = document.getElementById("resume-status");

function showResume() {
  const name = saved.resume;
  drop.classList.toggle("is-done", Boolean(name));
  document.getElementById("resume-title").textContent = name ? "Resume Uploaded" : "Upload Resume";
  document.getElementById("resume-file").textContent = name ?? "";
  drop.querySelector(".dropzone__icon").src = name ? "assets/icon-upload-done.svg" : "assets/icon-upload.svg";
  drop.querySelector(".dropzone__note").textContent = name
    ? "Click or drag a new file here to replace it."
    : "PDF or Word file. Click or drag it here.";
  resumeRemove.hidden = !name;
}

function useResume(file) {
  if (!file) return;
  saved.resume = file.name;
  remember();
  resumeStatus.textContent = "Saved on this computer";
  showResume();
}

resumeInput.addEventListener("change", () => useResume(resumeInput.files[0]));
drop.addEventListener("dragover", (event) => {
  event.preventDefault();
  drop.classList.add("is-dragging");
});
drop.addEventListener("dragleave", () => drop.classList.remove("is-dragging"));
drop.addEventListener("drop", (event) => {
  event.preventDefault();
  drop.classList.remove("is-dragging");
  useResume(event.dataTransfer.files[0]);
});
resumeRemove.addEventListener("click", () => {
  delete saved.resume;
  remember();
  resumeInput.value = "";
  resumeStatus.textContent = "Removed";
  showResume();
});

showResume();

// ---------- Link to Portfolio ----------

const form = document.getElementById("portfolio-form");
const input = document.getElementById("portfolio-input");
const savedBox = document.getElementById("portfolio-saved");
const link = document.getElementById("portfolio-link");
const portfolioStatus = document.getElementById("portfolio-status");

// "yourname.com" → "https://yourname.com"
function withHttps(url) {
  const trimmed = url.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function showPortfolio() {
  const url = saved.website; // the old page stored the website link under this name
  form.hidden = Boolean(url);
  savedBox.hidden = !url;
  if (url) {
    link.href = url;
    link.textContent = url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  }
}

input.addEventListener("blur", () => {
  if (input.value.trim() && !/^https?:\/\//i.test(input.value.trim())) input.value = withHttps(input.value);
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  saved.website = withHttps(input.value);
  remember();
  portfolioStatus.textContent = "";
  showPortfolio();
});

document.getElementById("portfolio-change").addEventListener("click", () => {
  input.value = saved.website ?? "";
  form.hidden = false;
  savedBox.hidden = true;
  input.focus();
});

document.getElementById("portfolio-copy").addEventListener("click", async (event) => {
  try {
    await navigator.clipboard.writeText(saved.website ?? "");
    event.target.textContent = "Copied";
  } catch {
    event.target.textContent = "Couldn’t copy";
  }
  setTimeout(() => (event.target.textContent = "Copy Link"), 1600);
});

showPortfolio();
