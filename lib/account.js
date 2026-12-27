// The extension's own sign-in and saved jobs, talking to Supabase directly.
//
// The extension signs in separately from the website (Chrome's sign-in window
// via chrome.identity), so each has its own session. If they shared one, each
// refresh would cancel the other's and people would keep getting signed out.
//
// Stored in chrome.storage.local:
//   account     – { accessToken, refreshToken, expiresAt, email, name }
//   pendingSave – the job someone clicked Add to List on before signing in
import { openAuthWindow } from "./auth-window.js";
import { SUPABASE_URL, SUPABASE_KEY } from "../docs/js/config.js";

export const SITE_URL = "https://alexkramer2.github.io/new-openings/";

const hasChrome = typeof chrome !== "undefined" && Boolean(chrome.storage?.local);

async function readStorage(key) {
  if (!hasChrome) return undefined;
  return (await chrome.storage.local.get(key))[key];
}

async function writeStorage(key, value) {
  if (!hasChrome) return;
  if (value === undefined) await chrome.storage.local.remove(key);
  else await chrome.storage.local.set({ [key]: value });
}

// Name and email are inside the access token itself.
function profileFrom(accessToken) {
  try {
    const payload = JSON.parse(atob(accessToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    const meta = payload.user_metadata ?? {};
    return { email: payload.email ?? "", name: meta.full_name || meta.name || payload.email || "" };
  } catch {
    return { email: "", name: "" };
  }
}

function accountFrom({ access_token, refresh_token, expires_at, expires_in }) {
  const expiresAt = Number(expires_at) || Math.floor(Date.now() / 1000) + Number(expires_in || 3600);
  return { accessToken: access_token, refreshToken: refresh_token, expiresAt, ...profileFrom(access_token) };
}

export async function getAccount() {
  return (await readStorage("account")) ?? null;
}

// Opens Google's sign-in in a small Chrome window. Run from the background
// worker: the popup closes as soon as that window takes focus.
export async function signIn() {
  const redirectTo = chrome.identity.getRedirectURL(); // https://<extension id>.chromiumapp.org/
  const url = `${SUPABASE_URL}/auth/v1/authorize?${new URLSearchParams({ provider: "google", redirect_to: redirectTo })}`;
  const result = await openAuthWindow({ url, interactive: true });
  const params = new URLSearchParams(new URL(result).hash.slice(1));
  if (params.get("error")) throw new Error(params.get("error_description") || params.get("error"));
  if (!params.get("access_token")) throw new Error("Sign-in didn’t finish");
  const account = accountFrom(Object.fromEntries(params));
  await writeStorage("account", account);
  return account;
}

export async function signOut() {
  const account = await getAccount();
  await writeStorage("account", undefined);
  if (account) {
    // Ends this session on Supabase too; the website's own sign-in is unaffected.
    await fetch(`${SUPABASE_URL}/auth/v1/logout?scope=local`, {
      method: "POST",
      headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${account.accessToken}` }
    }).catch(() => {});
  }
}

// Supabase's answers that mean the session is really over. Anything else (server
// down, paused, busy) is temporary and must not sign anyone out.
const SESSION_OVER = new Set([
  "refresh_token_not_found",
  "refresh_token_already_used",
  "session_not_found",
  "session_expired",
  "user_not_found",
  "user_banned"
]);

async function sessionIsOver(response) {
  if (![400, 401, 403, 404].includes(response.status)) return false;
  const answer = await response.json().catch(() => null);
  return SESSION_OVER.has(answer?.error_code) || answer?.error === "invalid_grant";
}

// A valid access token, refreshing it when it's about to expire.
// Returns null (and forgets the account) only if the session has ended;
// throws if the server can't be reached right now, so it's tried again later.
async function accessToken() {
  const account = await getAccount();
  if (!account) return null;
  if (account.expiresAt * 1000 - 60000 > Date.now()) return account.accessToken;

  const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
    method: "POST",
    headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: account.refreshToken })
  });
  if (!response.ok) {
    if (!(await sessionIsOver(response))) throw new Error(`Employ’s server isn’t answering (${response.status})`);
    // Signed in again or refreshed elsewhere in the meantime? Keep that session.
    const latest = await getAccount();
    if (latest && latest.refreshToken !== account.refreshToken) return latest.accessToken;
    await writeStorage("account", undefined);
    return null;
  }
  const fresh = accountFrom(await response.json());
  await writeStorage("account", fresh);
  return fresh.accessToken;
}

async function rest(path, options = {}) {
  const token = await accessToken();
  if (!token) throw new Error("signed-out");
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...options.headers }
  });
  if (!response.ok) throw new Error(`Saving failed (${response.status})`);
  return response.status === 204 || options.method === "POST" || options.method === "PATCH" ? null : response.json();
}

// Saves the job as the card looked when saved (match % and tag colors included),
// so the website can show it without the quiz answers. Saving twice is harmless.
export async function saveJob(job) {
  const { id, title, company, location, type, field, setting, pay, description, url, source, postedAt, match, fits } = job;
  await rest("saved_jobs?on_conflict=user_id,job_id", {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
    body: JSON.stringify({
      job_id: id,
      job: { id, title, company, location, type, field, setting, pay, description, url, source, postedAt, match, fits }
    })
  });
}

// IDs of everything this person has saved, so the popup can show "Saved ✓".
export async function savedJobIds() {
  try {
    const rows = await rest("saved_jobs?select=job_id");
    return new Set(rows.map((row) => row.job_id));
  } catch {
    return new Set();
  }
}

// Saved jobs not yet marked Applied, with what's needed to recognize them.
export async function jobsToMatch() {
  const rows = await rest(
    "saved_jobs?select=job_id,title:job->>title,company:job->>company,url:job->>url&status=eq.saved"
  );
  return rows ?? [];
}

// Saved jobs to check for taken-down postings: still to apply, not in the
// trash, not already flagged. Empty before 08-removed.sql has been run.
export async function jobsToCheckForRemoval() {
  try {
    const rows = await rest(
      "saved_jobs?select=job_id,url:job->>url&status=eq.saved&trashed_at=is.null&removed_at=is.null"
    );
    return rows ?? [];
  } catch {
    return [];
  }
}

// Flags a saved job's posting as taken down (the website shows the red "Removed" bar).
export async function markRemoved(jobId) {
  await rest(`saved_jobs?job_id=eq.${encodeURIComponent(jobId)}&removed_at=is.null`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ removed_at: new Date().toISOString() })
  });
}

// Applied jobs to look for email replies about (lib/gmail.js), in the shape
// docs/js/gmail-search.js expects. Empty before 09-email-updates.sql has been run.
export async function jobsForEmailCheck() {
  try {
    const rows = await rest(
      "saved_jobs?select=job_id,status,company:job->>company,applied_at,saved_at,email_update,email_update_at,email_thread&status=eq.applied&trashed_at=is.null"
    );
    return (rows ?? []).map((row) => ({
      id: row.job_id,
      status: row.status,
      company: row.company,
      appliedAt: row.applied_at,
      savedAt: row.saved_at,
      emailUpdate: row.email_update,
      emailUpdateAt: row.email_update_at,
      emailThread: row.email_thread
    }));
  } catch {
    return [];
  }
}

// Saves what Gmail found for a job: only the kind, date and conversation id.
export async function saveEmailUpdate(jobId, { kind, at, thread }) {
  await rest(`saved_jobs?job_id=eq.${encodeURIComponent(jobId)}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ email_update: kind, email_update_at: at, email_thread: thread })
  });
}

// Marks a saved job as Applied (the website shows the green "Applied" bar).
export async function markApplied(jobId) {
  await rest(`saved_jobs?job_id=eq.${encodeURIComponent(jobId)}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ status: "applied", applied_at: new Date().toISOString() })
  });
}

// Copies quiz details the website needs (your school) to your account.
// Quietly does nothing when signed out or before the profiles table exists.
export async function syncProfile() {
  if (!hasChrome || !(await getAccount())) return;
  const { quizAnswers = {} } = await chrome.storage.local.get("quizAnswers");
  const school = typeof quizAnswers.school === "string" ? quizAnswers.school.trim().slice(0, 200) : "";
  try {
    await rest("profiles?on_conflict=user_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ school: school || null, updated_at: new Date().toISOString() })
    });
  } catch {}
}

export async function setPendingSave(job) {
  await writeStorage("pendingSave", job);
}

// After signing in: save the job they clicked Add to List on, if any.
export async function savePendingJob() {
  const job = await readStorage("pendingSave");
  if (!job) return null;
  await saveJob(job);
  await writeStorage("pendingSave", undefined);
  return job;
}
