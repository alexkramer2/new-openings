// "+ Add a job from a link" on the website: the extension reads the job's page,
// scores it against the quiz like any other job, and saves it to the list.
//
// Most job sites (Greenhouse, Lever, Workday, Ashby, LinkedIn and many company
// career pages) put the full posting in the page as schema.org "JobPosting"
// data for Google Jobs. That's what's read here; if a page doesn't have it,
// the page title and description are used, and anything else stays "not listed".
//
// Reading other sites needs the optional permission in manifest.json, asked for
// once on permissions/permissions.html.
import { stripHtml, formatPay, finishJob } from "./normalize.js";
import { matchScore, tagFits } from "./fit.js";
import { getMatchAnswers } from "./store.js";
import { getAccount, saveJob } from "./account.js";

export const READ_PAGES = { origins: ["https://*/*", "http://*/*"] };
const MAX_BYTES = 3_000_000;

const TYPES = {
  FULL_TIME: "Full-Time",
  PART_TIME: "Part-Time",
  INTERN: "Internship",
  CONTRACTOR: "Contract/Freelance",
  TEMPORARY: "Contract/Freelance"
};

// HTML in JSON-LD is often escaped (&lt;p&gt;… or even &amp;lt;p&amp;gt;…), so
// turn the escapes back into characters first, then remove the tags.
const decode = (text) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");
const clean = (html) => stripHtml(decode(decode(String(html ?? ""))));

function findPosting(value) {
  if (!value || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findPosting(item);
      if (found) return found;
    }
    return null;
  }
  const type = [].concat(value["@type"] ?? []);
  if (type.includes("JobPosting")) return value;
  return findPosting(value["@graph"]);
}

function readJsonLd(html) {
  const blocks = html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const [, text] of blocks) {
    try {
      const found = findPosting(JSON.parse(text.trim()));
      if (found) return found;
    } catch {}
  }
  return null;
}

function meta(html, name) {
  const pattern = new RegExp(
    `<meta[^>]+(?:property|name)=["']${name}["'][^>]+content=["']([^"']*)["']|<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${name}["']`,
    "i"
  );
  const found = html.match(pattern);
  return found ? clean(found[1] ?? found[2]) : "";
}

function placeOf(posting) {
  const remote = /TELECOMMUTE/i.test(String(posting.jobLocationType ?? ""));
  const spot = [].concat(posting.jobLocation ?? [])[0]?.address ?? {};
  const where = [spot.addressLocality, spot.addressRegion].filter(Boolean).join(", ");
  return { location: where || (remote ? "Remote" : null), remote };
}

function payOf(posting) {
  const salary = posting.baseSalary ?? posting.estimatedSalary;
  const value = [].concat(salary?.value ?? salary ?? [])[0];
  if (!value) return null;
  const min = Number(value.minValue ?? value.value) || null;
  const max = Number(value.maxValue ?? value.value) || null;
  const per = /HOUR/i.test(value.unitText ?? salary.unitText ?? "") ? "hourly" : "yearly";
  return formatPay(min, max, per);
}

// The job as the extension's other sources build it (before finishJob).
export function jobFromPage(html, url, guess = {}) {
  const posting = readJsonLd(html);
  if (posting) {
    const { location, remote } = placeOf(posting);
    const fullText = clean(posting.description);
    const type = [].concat(posting.employmentType ?? []).map((t) => TYPES[String(t).toUpperCase()]).find(Boolean);
    return {
      title: clean(posting.title) || guess.title,
      company: clean(posting.hiringOrganization?.name) || guess.company,
      location,
      type,
      setting: remote ? "Remote" : undefined,
      pay: payOf(posting) ?? undefined,
      description: fullText,
      fullText,
      postedAt: posting.datePosted ?? null,
      found: "posting"
    };
  }
  // No posting data: page title and description, plus what the link says.
  const pageTitle = meta(html, "og:title") || clean(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
  const description = meta(html, "og:description") || meta(html, "description");
  return {
    title: guess.title && guess.title !== "Saved Job" ? guess.title : pageTitle.split(/\s[|\-–—]\s/)[0] || "Saved Job",
    company: guess.company,
    description,
    fullText: description,
    found: pageTitle ? "page" : "none"
  };
}

// Greenhouse and Lever pages don't carry the full posting, but both have
// public job APIs that do.
const LEVER_TYPES = { "full-time": "Full-Time", "part-time": "Part-Time", intern: "Internship", internship: "Internship", contract: "Contract/Freelance" };

export async function readFromApi(url, guess) {
  const link = new URL(url);
  const parts = link.pathname.split("/").filter(Boolean);

  if (/(^|\.)greenhouse\.io$/.test(link.hostname)) {
    const board = parts[0] === "embed" ? link.searchParams.get("for") : parts[0];
    const id = link.searchParams.get("gh_jid") ?? link.searchParams.get("token") ?? parts[parts.indexOf("jobs") + 1];
    if (!board || !/^\d+$/.test(id ?? "")) return null;
    const response = await fetch(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs/${id}?content=true`);
    if (!response.ok) return null;
    const data = await response.json();
    const fullText = clean(data.content);
    const location = data.location?.name ?? null;
    return {
      title: clean(data.title) || guess.title,
      company: clean(data.company_name) || guess.company,
      location: location?.split(/\s*[•;]\s*/)[0] ?? null,
      setting: /remote/i.test(location ?? "") ? "Remote" : undefined,
      description: fullText,
      fullText,
      postedAt: data.first_published ?? data.updated_at ?? null,
      found: "posting"
    };
  }

  if (link.hostname === "jobs.lever.co" && parts.length >= 2) {
    const response = await fetch(`https://api.lever.co/v0/postings/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}`);
    if (!response.ok) return null;
    const data = await response.json();
    const fullText = clean(`${data.descriptionPlain ?? ""} ${(data.lists ?? []).map((l) => `${l.text} ${clean(l.content)}`).join(" ")}`);
    const range = data.salaryRange;
    return {
      title: clean(data.text) || guess.title,
      company: guess.company,
      location: data.categories?.location ?? null,
      type: LEVER_TYPES[String(data.categories?.commitment ?? "").toLowerCase()],
      setting: data.workplaceType === "remote" ? "Remote" : data.workplaceType === "hybrid" ? "Hybrid" : data.workplaceType === "onsite" ? "On-site" : undefined,
      pay: range ? formatPay(range.min, range.max, /hour/i.test(range.interval ?? "") ? "hourly" : "yearly") ?? undefined : undefined,
      description: fullText,
      fullText,
      postedAt: data.createdAt ? new Date(data.createdAt).toISOString() : null,
      found: "posting"
    };
  }
  return null;
}

// Reads the link, scores it and saves it. Returns { ok, job } or { error }.
export async function addJobFromLink(url, guess = {}) {
  if (!/^https?:\/\//i.test(url)) return { error: "bad-link" };
  if (!(await chrome.permissions.contains(READ_PAGES))) {
    chrome.tabs.create({ url: chrome.runtime.getURL("permissions/permissions.html") });
    return { error: "needs-permission" };
  }
  if (!(await getAccount())) return { error: "signed-out" };

  let raw = null;
  try {
    raw = await readFromApi(url, guess);
  } catch {}
  if (!raw) {
    let html = "";
    try {
      const response = await fetch(url, { credentials: "include", redirect: "follow" });
      if (!response.ok) return { error: "unreadable", status: response.status };
      html = (await response.text()).slice(0, MAX_BYTES);
    } catch {
      return { error: "unreadable" };
    }
    raw = jobFromPage(html, url, guess);
  }
  if (raw.found === "none") return { error: "unreadable" };
  const answers = await getMatchAnswers();
  const job = finishJob(
    {
      ...raw,
      id: `added-${Date.now().toString(36)}`,
      source: guess.source || new URL(url).hostname.replace(/^www\./, ""),
      url
    },
    answers
  );
  delete job.found;
  const finished = { ...job, match: matchScore(job, answers), fits: tagFits(job, answers) };
  try {
    await saveJob(finished);
  } catch {
    return { error: "save-failed" };
  }
  return { ok: true, job: finished, from: raw.found };
}
