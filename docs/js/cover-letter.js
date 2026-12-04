// Cover Letter page: write one letter with blanks ([Company], [Job Title],
// [Date]), save it to the account, then fill the blanks in for a job and copy
// or download the finished letter.
//
// The letter is formatted text, like a doc: text color, text size and images.
// It's kept as simple HTML (only the tags and styles in ALLOWED below; images
// are shrunk and stored inside the letter). Letters saved before formatting
// existed were plain text and are turned into HTML when they load.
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

const editor = document.getElementById("letter-text");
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

// ---------- Formatted text: what's allowed, and turning old plain text into it ----------

const ALLOWED = new Set(["DIV", "P", "BR", "SPAN", "B", "STRONG", "I", "EM", "U", "IMG"]);
const MAX_IMAGE = 640; // px wide

const escapeHtml = (value) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function textToHtml(text) {
  return text
    .split("\n")
    .map((line) => `<div>${line ? escapeHtml(line) : "<br>"}</div>`)
    .join("");
}

// Keeps only the allowed tags, text color and text size, and pictures that are
// stored inside the letter. Everything else (scripts, links, pasted page styles)
// is dropped, keeping its text.
function clean(html) {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
  const walk = (node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === Node.TEXT_NODE) continue;
      if (child.nodeType !== Node.ELEMENT_NODE) {
        child.remove();
        continue;
      }
      walk(child);
      let tag = child.tagName;
      if (tag === "FONT") tag = "SPAN";
      if (!ALLOWED.has(tag)) {
        // block elements become a line; anything else just keeps its contents
        const replacement = /^(H\d|LI|UL|OL|SECTION|ARTICLE|BLOCKQUOTE|TR|TABLE)$/.test(child.tagName)
          ? Object.assign(doc.createElement("div"), {})
          : doc.createDocumentFragment();
        replacement.append(...child.childNodes);
        child.replaceWith(replacement);
        continue;
      }
      const color = child.style?.color || child.getAttribute("color");
      const size = child.style?.fontSize;
      const src = child.getAttribute("src");
      const kept = doc.createElement(tag);
      if (tag === "IMG") {
        if (!/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(src ?? "")) {
          child.remove();
          continue;
        }
        kept.setAttribute("src", src);
        kept.setAttribute("alt", child.getAttribute("alt") ?? "");
        // a size set by dragging its corner
        if (/^\d{2,4}px$/.test(child.style?.width ?? "")) kept.style.width = child.style.width;
      }
      if (color) kept.style.color = color;
      if (size && /^\d{1,2}(\.\d+)?px$/.test(size)) kept.style.fontSize = size;
      kept.append(...child.childNodes);
      child.replaceWith(kept);
    }
  };
  const root = doc.body.firstElementChild;
  walk(root);
  return root.innerHTML;
}

const looksLikeHtml = (body) => /^\s*<(div|p|span|br|img|b|i|u|strong|em)\b/i.test(body ?? "");
const toHtml = (body) => (looksLikeHtml(body) ? clean(body) : textToHtml(body ?? ""));

const letterHtml = () => clean(editor.innerHTML);
const letterText = () => editor.innerText.replace(/\n{3,}/g, "\n\n").trim();
const isEmpty = () => !editor.innerText.trim() && !editor.querySelector("img");

// ---------- Filling in the blanks ----------

function today() {
  return new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

const BLANKS = {
  company: /\[company( name)?\]/gi,
  title: /\[(job title|position|role)\]/gi,
  date: /\[date\]/gi
};

function valueFor(blank) {
  if (new RegExp(BLANKS.company.source, "i").test(blank)) return company.value.trim();
  if (new RegExp(BLANKS.title.source, "i").test(blank)) return title.value.trim();
  if (new RegExp(BLANKS.date.source, "i").test(blank)) return today();
  return null;
}

// The letter with its blanks filled, as a formatted copy. With `marks`, filled
// words are highlighted green and blanks still left gray (the preview).
function filledCopy({ marks = false } = {}) {
  const box = document.createElement("div");
  box.innerHTML = letterHtml();
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) texts.push(walker.currentNode);
  for (const node of texts) {
    const parts = node.nodeValue.split(/(\[[^\]\n]{1,160}\])/g);
    if (parts.length === 1) continue;
    const pieces = parts.map((part) => {
      if (!/^\[.*\]$/.test(part)) return document.createTextNode(part);
      const value = valueFor(part);
      if (!marks) return document.createTextNode(value || part);
      const mark = document.createElement("mark");
      mark.className = value ? "is-filled" : "is-open";
      mark.textContent = value || part;
      return mark;
    });
    node.replaceWith(...pieces);
  }
  return box;
}

function renderPreview() {
  if (isEmpty()) {
    preview.replaceChildren(Object.assign(document.createElement("p"), {
      className: "letter__empty",
      textContent: "Your finished letter shows up here."
    }));
    return;
  }
  preview.replaceChildren(...filledCopy({ marks: true }).childNodes);
}

// Any other [bracket] the person wrote (like "[why this company]") still needs them.
function openBlanks() {
  const text = filledCopy().textContent;
  return [...new Set(text.match(/\[[^\]\n]{1,160}\]/g) ?? [])];
}

// ---------- Writing ----------

// Remember where the cursor was in the letter, so the toolbar (which takes
// focus) can put the color, size, picture or blank there.
let lastRange = null;
document.addEventListener("selectionchange", () => {
  const selection = document.getSelection();
  if (!selection.rangeCount || !editor.contains(selection.anchorNode)) return;
  lastRange = selection.getRangeAt(0).cloneRange();
  // the size picker shows the size of the text at the cursor, like a doc
  const at = selection.anchorNode.nodeType === Node.ELEMENT_NODE ? selection.anchorNode : selection.anchorNode.parentElement;
  const size = String(Math.round(parseFloat(getComputedStyle(at).fontSize)));
  if ([...sizeSelect.options].some((option) => option.value === size)) sizeSelect.value = size;
});

function restoreSelection() {
  editor.focus();
  const selection = document.getSelection();
  if (lastRange && editor.contains(lastRange.startContainer)) {
    selection.removeAllRanges();
    selection.addRange(lastRange);
  } else {
    // no cursor yet: put it at the end
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }
}

document.execCommand("styleWithCSS", false, true);

for (const button of document.querySelectorAll(".letter__blank")) {
  button.addEventListener("mousedown", (event) => event.preventDefault()); // keep the cursor in the letter
  button.addEventListener("click", () => {
    restoreSelection();
    document.execCommand("insertText", false, button.dataset.blank);
    onEdit();
  });
}

// Text color
const colorInput = document.getElementById("text-color");
const colorBar = document.getElementById("color-bar");
colorInput.addEventListener("input", () => {
  colorBar.style.background = colorInput.value;
  restoreSelection();
  document.execCommand("foreColor", false, colorInput.value);
  onEdit();
});

// Text size: the browser only knows sizes 1–7, so mark the text with 7 and
// swap that for the real size in px.
const sizeSelect = document.getElementById("text-size");
sizeSelect.addEventListener("change", () => {
  restoreSelection();
  document.execCommand("styleWithCSS", false, false);
  document.execCommand("fontSize", false, "7");
  document.execCommand("styleWithCSS", false, true);
  for (const font of editor.querySelectorAll('font[size="7"]')) {
    const span = document.createElement("span");
    span.style.fontSize = `${sizeSelect.value}px`;
    if (font.getAttribute("color")) span.style.color = font.getAttribute("color");
    span.append(...font.childNodes);
    font.replaceWith(span);
  }
  for (const styled of editor.querySelectorAll('[style*="xxx-large"]')) styled.style.fontSize = `${sizeSelect.value}px`;
  onEdit();
});

// Image: shrunk to fit the letter and stored inside it.
const imageInput = document.getElementById("image-input");
imageInput.addEventListener("change", async () => {
  const file = imageInput.files[0];
  imageInput.value = "";
  if (!file) return;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_IMAGE / bitmap.width);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const png = /png|gif|webp/.test(file.type);
    const src = canvas.toDataURL(png ? "image/png" : "image/jpeg", 0.85);
    restoreSelection();
    document.execCommand("insertImage", false, src);
    const added = [...editor.querySelectorAll("img")].find((img) => img.getAttribute("src") === src);
    if (added) selectImage(added);
    onEdit();
  } catch {
    saveStatus.textContent = "That file couldn’t be added as an image.";
  }
});

// ---------- Pictures: click to select, drag to move, drag the corner to resize ----------

const handle = Object.assign(document.createElement("div"), { className: "letter__image-handle", hidden: true });
handle.title = "Drag to resize";
const dropLine = Object.assign(document.createElement("div"), { className: "letter__drop-line", hidden: true });
document.body.append(handle, dropLine);
let selectedImage = null;

function placeHandle() {
  if (!selectedImage || !editor.contains(selectedImage)) {
    selectImage(null);
    return;
  }
  const box = selectedImage.getBoundingClientRect();
  const area = editor.getBoundingClientRect();
  // hide it while the picture's corner is scrolled out of the letter box
  const visible = box.bottom >= area.top && box.bottom <= area.bottom;
  handle.hidden = !visible;
  handle.style.left = `${box.right}px`;
  handle.style.top = `${box.bottom}px`;
}

function selectImage(img) {
  selectedImage?.classList.remove("is-selected");
  selectedImage = img;
  img?.classList.add("is-selected");
  handle.hidden = !img;
  if (img) placeHandle();
}

editor.addEventListener("scroll", placeHandle);
window.addEventListener("scroll", placeHandle, { passive: true });
window.addEventListener("resize", placeHandle);

// Where a moved picture would land: between two lines of the letter (never in
// the middle of a line, which would split words and blanks like [Company]).
// Returns { before: the line it goes in front of (or null for the end), y }.
function dropSpot(y, img) {
  const lines = [...editor.children].filter((line) => line !== img);
  for (const line of lines) {
    const box = line.getBoundingClientRect();
    if (y < box.top + box.height / 2) return { before: line, y: box.top };
  }
  const last = lines.at(-1)?.getBoundingClientRect();
  return { before: null, y: last ? last.bottom : editor.getBoundingClientRect().top };
}

editor.addEventListener("dragstart", (event) => {
  if (event.target.tagName === "IMG") event.preventDefault(); // moving is handled below
});

editor.addEventListener("pointerdown", (event) => {
  const img = event.target.closest?.("img");
  if (!img || !editor.contains(img)) {
    selectImage(null);
    return;
  }
  event.preventDefault();
  selectImage(img);
  const startX = event.clientX;
  const startY = event.clientY;
  let moving = false;
  let target = null;
  // a picture inside a line of text is moved out to its own line when dropped

  const onMove = (move) => {
    if (!moving && Math.hypot(move.clientX - startX, move.clientY - startY) < 5) return;
    if (!moving) {
      moving = true;
      editor.classList.add("is-moving-image");
      handle.hidden = true;
    }
    const area = editor.getBoundingClientRect();
    const inside = move.clientX >= area.left && move.clientX <= area.right && move.clientY >= area.top && move.clientY <= area.bottom;
    target = inside ? dropSpot(move.clientY, img.parentElement === editor ? img : null) : null;
    dropLine.hidden = !target;
    if (!target) return;
    // a line across the letter where the picture will go
    dropLine.style.left = `${area.left + 16}px`;
    dropLine.style.width = `${area.width - 32}px`;
    dropLine.style.top = `${Math.min(Math.max(target.y, area.top), area.bottom) - 1}px`;
  };
  const onUp = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    editor.classList.remove("is-moving-image");
    dropLine.hidden = true;
    if (moving && target) {
      const oldLine = img.parentElement !== editor ? img.parentElement : null;
      editor.insertBefore(img, target.before);
      // a line that held only the picture is now empty; drop it
      if (oldLine && oldLine !== editor && !oldLine.textContent.trim() && !oldLine.querySelector("img")) oldLine.remove();
      onEdit();
    }
    selectImage(img);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
});

handle.addEventListener("pointerdown", (event) => {
  if (!selectedImage) return;
  event.preventDefault();
  const img = selectedImage;
  const startX = event.clientX;
  const startWidth = img.getBoundingClientRect().width;
  const most = editor.clientWidth - 40;
  const onMove = (move) => {
    const width = Math.round(Math.min(most, Math.max(40, startWidth + move.clientX - startX)));
    img.style.width = `${width}px`;
    placeHandle();
  };
  const onUp = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    onEdit();
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
});

// Delete or Backspace removes a selected picture; typing anything else deselects it.
editor.addEventListener("keydown", (event) => {
  if (!selectedImage) return;
  if (event.key === "Delete" || event.key === "Backspace") {
    event.preventDefault();
    selectedImage.remove();
    selectImage(null);
    onEdit();
  } else if (!["Shift", "Meta", "Control", "Alt"].includes(event.key)) {
    selectImage(null);
  }
});

document.addEventListener("pointerdown", (event) => {
  if (selectedImage && !editor.contains(event.target) && event.target !== handle) selectImage(null);
});

// Pasting: keep the text (and simple formatting), not the other page's styles.
editor.addEventListener("paste", (event) => {
  const html = event.clipboardData.getData("text/html");
  const text = event.clipboardData.getData("text/plain");
  event.preventDefault();
  if (html) document.execCommand("insertHTML", false, clean(html));
  else document.execCommand("insertText", false, text);
});

function onEdit() {
  // an editor that's been emptied can keep a stray <br>; clear it so the placeholder shows
  if (!editor.innerText.trim() && !editor.querySelector("img")) editor.innerHTML = "";
  const changed = letterHtml() !== savedBody;
  saveButton.disabled = !changed;
  saveStatus.textContent = changed ? "Not saved yet" : saveStatus.textContent;
  try {
    localStorage.setItem(DRAFT_KEY, letterHtml()); // a draft, in case the page closes
  } catch {}
  renderPreview();
  placeHandle();
}

editor.addEventListener("input", onEdit);

// Leaving with unsaved changes asks first.
window.addEventListener("beforeunload", (event) => {
  if (letterHtml() !== savedBody) event.preventDefault();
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
  const body = letterHtml();
  let savedOnline = false;
  if (!DEMO && user) {
    const { error } = await supabase
      .from("cover_letters")
      .upsert({ user_id: user.id, body, updated_at: new Date().toISOString() });
    savedOnline = !error;
  }
  try {
    localStorage.setItem(SAVED_KEY, body);
    localStorage.setItem(DRAFT_KEY, body);
  } catch {}
  savedBody = body;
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
  if (isEmpty()) {
    useStatus.textContent = "Write your letter first.";
    return false;
  }
  useStatus.textContent = left.length ? `Still to fill in: ${left.join(", ")}` : "";
  return true;
}

// The filled letter as plain text (line breaks kept), for pasting into a plain box.
function filledText() {
  const box = filledCopy();
  box.style.cssText = "position:fixed;left:-9999px;top:0;white-space:pre-wrap";
  document.body.append(box);
  const text = box.innerText.replace(/\n{3,}/g, "\n\n").trim();
  box.remove();
  return text;
}

// Copy: formatted (with pictures) where formatting is accepted, plain text elsewhere.
document.getElementById("copy-letter").addEventListener("click", async () => {
  if (!readyToUse()) return;
  const note = useStatus.textContent;
  const html = filledCopy().innerHTML;
  const text = filledText();
  try {
    if (window.ClipboardItem) {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([html], { type: "text/html" }),
          "text/plain": new Blob([text], { type: "text/plain" })
        })
      ]);
    } else {
      await navigator.clipboard.writeText(text);
    }
    useStatus.textContent = note ? `Copied. ${note}` : "Copied. Paste it into your application.";
  } catch {
    useStatus.textContent = "Couldn’t copy. Select the letter below and copy it instead.";
  }
});

// Download: a PDF of the filled-in letter (US Letter, 1-inch margins) with its
// colors, text sizes and pictures. The text stays real text (selectable and
// searchable). Made with jsPDF, loaded the first time you download.
const JSPDF_URL = "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js";
let jsPdfLoading = null;
function loadJsPdf() {
  if (window.jspdf?.jsPDF) return Promise.resolve(window.jspdf.jsPDF);
  jsPdfLoading ??= new Promise((resolve, reject) => {
    const script = Object.assign(document.createElement("script"), { src: JSPDF_URL, async: true });
    script.onload = () => resolve(window.jspdf.jsPDF);
    script.onerror = () => {
      jsPdfLoading = null;
      reject(new Error("The PDF maker couldn’t load. Check your connection and try again."));
    };
    document.head.append(script);
  });
  return jsPdfLoading;
}

const PT = 0.75; // 1px on screen = 0.75pt in the PDF (16px text → 12pt)

function rgbOf(color) {
  const probe = document.createElement("span");
  probe.style.color = color;
  document.body.append(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return (value.match(/\d+(\.\d+)?/g) ?? [0, 0, 0]).slice(0, 3).map(Number);
}

// The letter as lines of styled pieces: [{ kind: "text", runs: [...] } | { kind: "image", img } | { kind: "blank" }]
function letterBlocks(box) {
  const blocks = [];
  let runs = [];
  const flush = (force) => {
    if (runs.some((run) => run.text.trim()) || force) blocks.push(runs.length ? { kind: "text", runs } : { kind: "blank" });
    runs = [];
  };
  const visit = (node, style) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.nodeValue) runs.push({ text: node.nodeValue.replace(/\n/g, " "), ...style });
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = node.tagName;
    if (tag === "BR") {
      flush(true);
      return;
    }
    if (tag === "IMG") {
      flush(false);
      blocks.push({ kind: "image", img: node });
      return;
    }
    const next = { ...style };
    if (node.style.color) next.color = node.style.color;
    if (node.style.fontSize) next.size = parseFloat(node.style.fontSize);
    if (tag === "B" || tag === "STRONG") next.bold = true;
    if (tag === "I" || tag === "EM") next.italic = true;
    if (tag === "U") next.underline = true;
    const block = tag === "DIV" || tag === "P";
    if (block) flush(false);
    for (const child of node.childNodes) visit(child, next);
    if (block) flush(false);
  };
  for (const child of box.childNodes) visit(child, { size: 16, color: "#000000" });
  flush(false);
  // an empty <div><br></div> line comes out as one blank line
  return blocks.filter((block, i) => !(block.kind === "text" && !block.runs.some((r) => r.text.trim()) && blocks[i - 1]?.kind === "blank"));
}

async function letterPdf() {
  const JsPdf = await loadJsPdf();
  const doc = new JsPdf({ unit: "pt", format: "letter" });
  const margin = 72;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const width = pageWidth - margin * 2;
  let y = margin;

  const room = (needed) => {
    if (y + needed > pageHeight - margin) {
      doc.addPage();
      y = margin;
    }
  };
  const fontFor = (run) =>
    doc.setFont("helvetica", run.bold && run.italic ? "bolditalic" : run.bold ? "bold" : run.italic ? "italic" : "normal");

  for (const block of letterBlocks(filledCopy())) {
    if (block.kind === "blank") {
      y += 12 * 1.45;
      continue;
    }
    if (block.kind === "image") {
      const picture = new Image();
      picture.src = block.img.getAttribute("src");
      await picture.decode().catch(() => {});
      if (!picture.naturalWidth) continue;
      const shownPx = parseFloat(block.img.style.width) || picture.naturalWidth;
      const w = Math.min(shownPx * PT, width);
      const h = w * (picture.naturalHeight / picture.naturalWidth);
      room(h + 8);
      const format = /^data:image\/png/i.test(picture.src) ? "PNG" : "JPEG";
      doc.addImage(picture.src, format, margin, y + 4, w, h);
      y += h + 8;
      continue;
    }

    // text: lay the words out in lines that fit the page width
    let line = [];
    let x = 0;
    const finishLine = () => {
      const tallest = Math.max(12, ...line.map((piece) => piece.size));
      const height = tallest * 1.45;
      room(height);
      const baseline = y + tallest;
      for (const piece of line) {
        fontFor(piece);
        doc.setFontSize(piece.size);
        doc.setTextColor(...piece.rgb);
        doc.text(piece.text, margin + piece.x, baseline);
        if (piece.underline) {
          doc.setDrawColor(...piece.rgb);
          doc.setLineWidth(Math.max(0.5, piece.size / 18));
          doc.line(margin + piece.x, baseline + 1.5, margin + piece.x + piece.w, baseline + 1.5);
        }
      }
      y += height;
      line = [];
      x = 0;
    };
    for (const run of block.runs) {
      const size = run.size * PT;
      const rgb = rgbOf(run.color);
      for (const word of run.text.split(/(\s+)/)) {
        if (!word) continue;
        fontFor(run);
        doc.setFontSize(size);
        const space = /^\s+$/.test(word);
        const text = space ? " " : word;
        const w = doc.getTextWidth(text);
        if (space && x === 0) continue; // no space at the start of a line
        if (!space && x + w > width && x > 0) finishLine();
        if (space && x + w > width) continue;
        line.push({ text, x, w, size, rgb, bold: run.bold, italic: run.italic, underline: run.underline });
        x += w;
      }
    }
    finishLine();
  }
  return doc;
}

const downloadButton = document.getElementById("download-letter");
downloadButton.addEventListener("click", async () => {
  if (!readyToUse()) return;
  const note = useStatus.textContent;
  const name = (company.value.trim() || "Cover Letter").replace(/[^\w -]+/g, "").trim();
  downloadButton.disabled = true;
  useStatus.textContent = "Making your PDF…";
  try {
    const doc = await letterPdf();
    doc.save(`${name} Cover Letter.pdf`);
    useStatus.textContent = note ? `Downloaded. ${note}` : "Downloaded as a PDF.";
  } catch (error) {
    useStatus.textContent = error.message || "Couldn’t make the PDF. Try again.";
  } finally {
    downloadButton.disabled = false;
  }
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
  const saved = online?.body ?? localSaved ?? "";
  savedBody = saved ? toHtml(saved) : "";
  // Unsaved changes from last time come back too (Save is then available).
  const start = draft ?? (saved || (DEMO ? SAMPLE_LETTER : ""));
  editor.innerHTML = start ? toHtml(start) : "";
  // a letter that was plain text counts as saved once it's turned into HTML
  if (saved && !looksLikeHtml(saved)) savedBody = letterHtml();
  saveStatus.textContent = online ? "Saved to your account" : saved ? "Saved on this computer" : "";
  saveButton.disabled = letterHtml() === savedBody;

  jobs = await loadJobs();
  fillJobs();
  renderPreview();
}
