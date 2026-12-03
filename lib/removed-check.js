// Notices when a saved job's posting has been taken down, so the website can
// show a red "Removed" banner on it.
//
// Runs with the hourly alarm, but checks the list at most every 6 hours.
// A posting only counts as removed after it looks gone on two checks at least
// an hour apart, so a site that's briefly down doesn't flag anything.
//
// How "gone" is decided:
//   The Muse jobs        → The Muse's job API answers "not found"
//   Greenhouse / Lever   → their public job APIs answer "not found"
//   any other link       → the page answers 404/410, says the job is closed or
//                          expired, or its posting data has an end date that's passed.
//                          (Needs the optional "read job pages" permission, the same one
//                          "Add +" on the website asks for. Without it these are skipped.)
// Anything else (no answer, blocked, server errors) is "unknown" and changes nothing.
import { getAccount, jobsToCheckForRemoval, markRemoved } from "./account.js";
import { getSources, saveSources } from "./store.js";
import { READ_PAGES } from "./job-from-link.js";

const HOUR = 3600000;
const EVERY = 6 * HOUR;
const STRIKES_NEEDED = 2;
const MAX_PER_CHECK = 50;
const MUSE_LIMIT = 2500;
const MUSE_KEEP_FREE = 300; // leave room for finding new jobs

const CLOSED_WORDS =
  /no longer (?:accepting applications|available|active|open|posted)|(?:job|posting|position|role|vacancy|listing) (?:has )?(?:expired|been filled|been removed|been closed|is closed|is no longer)|(?:this|the) (?:job|posting|position|role) (?:was|has been) (?:removed|closed|filled)|applications? (?:are |is )?(?:now )?closed/i;

const gone = "gone";
const live = "live";
const unknown = "unknown";

async function apiStatus(url) {
  try {
    const response = await fetch(url);
    if (response.status === 404 || response.status === 410) return gone;
    return response.ok ? live : unknown;
  } catch {
    return unknown;
  }
}

function postingEnded(html) {
  for (const [, text] of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    const end = text.match(/"validThrough"\s*:\s*"([^"]+)"/)?.[1];
    if (end && !Number.isNaN(Date.parse(end)) && Date.parse(end) < Date.now()) return true;
  }
  return false;
}

async function pageStatus(url, canReadPages) {
  if (!canReadPages) return unknown;
  try {
    const response = await fetch(url, { credentials: "omit", redirect: "follow" });
    if (response.status === 404 || response.status === 410) return gone;
    if (!response.ok) return unknown;
    // Greenhouse sends a closed job back to the company's board with ?error=true
    if (/[?&]error=true\b/.test(response.url)) return gone;
    const html = (await response.text()).slice(0, 3_000_000);
    if (postingEnded(html)) return gone;
    const visible = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ");
    return CLOSED_WORDS.test(visible) ? gone : live;
  } catch {
    return unknown;
  }
}

async function postingStatus({ job_id: jobId, url }, context) {
  const muse = /^muse-(\d+)$/.exec(jobId ?? "");
  if (muse) {
    if (context.museLeft <= 0) return unknown;
    context.museLeft -= 1;
    context.museUsed += 1;
    return apiStatus(`https://www.themuse.com/api/public/jobs/${muse[1]}`);
  }
  if (!url || !/^https?:\/\//i.test(url)) return unknown;
  const link = new URL(url);
  const parts = link.pathname.split("/").filter(Boolean);
  if (/(^|\.)greenhouse\.io$/.test(link.hostname)) {
    const board = parts[0] === "embed" ? link.searchParams.get("for") : parts[0];
    const id = link.searchParams.get("gh_jid") ?? link.searchParams.get("token") ?? parts[parts.indexOf("jobs") + 1];
    if (board && /^\d+$/.test(id ?? "")) {
      return apiStatus(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs/${id}`);
    }
  }
  if (link.hostname === "jobs.lever.co" && parts.length >= 2) {
    return apiStatus(`https://api.lever.co/v0/postings/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}`);
  }
  return pageStatus(url, context.canReadPages);
}

let running = false;

export async function checkRemovedJobs({ force = false } = {}) {
  if (running || !(await getAccount())) return;
  const { removedCheck = {} } = await chrome.storage.local.get("removedCheck");
  const strikes = removedCheck.strikes ?? {};
  if (!force && Date.now() - (removedCheck.checkedAt ?? 0) < EVERY) return;

  running = true;
  try {
    const jobs = (await jobsToCheckForRemoval()).slice(0, MAX_PER_CHECK);
    const sources = await getSources();
    const context = {
      canReadPages: await chrome.permissions.contains(READ_PAGES),
      museLeft: Math.max(0, MUSE_LIMIT - MUSE_KEEP_FREE - (sources.usage.muse ?? 0)),
      museUsed: 0
    };
    const stillSaved = new Set(jobs.map((job) => job.job_id));

    for (const job of jobs) {
      const status = await postingStatus(job, context);
      const id = job.job_id;
      if (status === live) delete strikes[id];
      if (status !== gone) continue;
      const last = strikes[id];
      // count a strike only once per hour, even when "Check now" is pressed repeatedly
      if (last && Date.now() - last.at < HOUR) continue;
      const count = (last?.count ?? 0) + 1;
      if (count >= STRIKES_NEEDED) {
        try {
          await markRemoved(id);
          delete strikes[id];
        } catch {
          strikes[id] = { count, at: Date.now() };
        }
      } else {
        strikes[id] = { count, at: Date.now() };
      }
    }

    // forget strikes for jobs that were trashed, applied to or flagged since
    for (const id of Object.keys(strikes)) if (!stillSaved.has(id)) delete strikes[id];

    if (context.museUsed) {
      const fresh = await getSources();
      await saveSources({ usage: { ...fresh.usage, muse: (fresh.usage.muse ?? 0) + context.museUsed } });
    }
    await chrome.storage.local.set({ removedCheck: { checkedAt: Date.now(), strikes } });
  } finally {
    running = false;
  }
}
