// Gmail, checked automatically by the extension (every 3 hours, even when the
// website is closed). Connect once from the website's Settings page.
//
// Google access comes from Chrome's sign-in window (chrome.identity), which can
// renew it quietly afterwards, so no pop-ups after the first time. The email is
// read here, on your computer; only the result (call or interview, its date and
// the Gmail conversation id) is saved to your account. Same rules as the
// website: docs/js/gmail-search.js.
//
// Needs the extension's fixed ID (the "key" in manifest.json), because Google
// sends access back to https://<extension id>.chromiumapp.org/, which has to be
// listed on the Google Cloud client.
import { GOOGLE_CLIENT_ID } from "../docs/js/config.js";
import { findUpdatesWithToken } from "../docs/js/gmail-search.js";
import { openAuthWindow, isBusy } from "./auth-window.js";
import { getAccount, jobsForEmailCheck, saveEmailUpdate } from "./account.js";

const SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const EVERY = 3 * 3600000;
const RANK = { call: 1, interview: 2 };

// storage.local "gmail": { connected, checkedAt, needsReconnect, found }
// storage.session "gmailToken": { token, expiresAt } (cleared when Chrome closes)
async function getState() {
  return (await chrome.storage.local.get("gmail")).gmail ?? {};
}
async function setState(patch) {
  await chrome.storage.local.set({ gmail: { ...(await getState()), ...patch } });
}

async function authorize(interactive) {
  const account = await getAccount();
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    response_type: "token",
    redirect_uri: chrome.identity.getRedirectURL(),
    scope: SCOPE,
    include_granted_scopes: "true"
  });
  if (account?.email) params.set("login_hint", account.email);
  if (!interactive) params.set("prompt", "none");
  const result = await openAuthWindow({ url: `https://accounts.google.com/o/oauth2/v2/auth?${params}`, interactive });
  const answer = new URLSearchParams(new URL(result).hash.slice(1));
  if (answer.get("error")) throw new Error(answer.get("error"));
  const token = answer.get("access_token");
  if (!token || !(answer.get("scope") ?? "").includes(SCOPE)) throw new Error("Gmail access wasn’t allowed.");
  await chrome.storage.session.set({
    gmailToken: { token, expiresAt: Date.now() + Number(answer.get("expires_in") || 3600) * 1000 }
  });
  return token;
}

// A good token: the saved one, or a quiet renewal (no window). Null if Google
// needs you to click something again.
async function token() {
  const { gmailToken } = await chrome.storage.session.get("gmailToken");
  if (gmailToken && gmailToken.expiresAt - 60000 > Date.now()) return gmailToken.token;
  try {
    return await authorize(false);
  } catch (error) {
    // Another Google window is open: not a lost connection, so try again next time.
    if (isBusy(error)) throw error;
    return null;
  }
}

export async function gmailStatus() {
  const { connected = false, checkedAt = 0, needsReconnect = false } = await getState();
  return { connected, checkedAt, needsReconnect, ready: Boolean(GOOGLE_CLIENT_ID) };
}

// From "Connect Gmail" on the website: opens Google's window, then checks right away.
export async function connectGmail() {
  if (!GOOGLE_CLIENT_ID) return { error: "Gmail isn’t set up yet." };
  if (!(await getAccount())) return { error: "Sign in to the extension first (open it from the toolbar)." };
  try {
    await authorize(true);
  } catch (error) {
    const closed = /did not approve|canceled|cancelled|closed/i.test(error.message);
    return { error: closed ? "closed" : error.message };
  }
  await setState({ connected: true, needsReconnect: false });
  await checkGmail({ force: true });
  return { ok: true, ...(await gmailStatus()) };
}

export async function disconnectGmail() {
  const { gmailToken } = await chrome.storage.session.get("gmailToken");
  await chrome.storage.session.remove("gmailToken");
  await chrome.storage.local.remove("gmail");
  if (gmailToken?.token) {
    // tells Google to cancel the access
    await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(gmailToken.token)}`, { method: "POST" }).catch(() => {});
  }
  return { ok: true };
}

let running = false;

// Every hour with the other checks; actually runs every 3 hours (or when forced).
export async function checkGmail({ force = false } = {}) {
  const state = await getState();
  if (running || !state.connected || !GOOGLE_CLIENT_ID || !(await getAccount())) return { skipped: true };
  if (!force && Date.now() - (state.checkedAt ?? 0) < EVERY) return { skipped: true };

  running = true;
  try {
    const gmailToken = await token();
    if (!gmailToken) {
      await setState({ needsReconnect: true });
      return { error: "reconnect" };
    }
    const jobs = await jobsForEmailCheck();
    const found = await findUpdatesWithToken(jobs, gmailToken);
    let saved = 0;
    for (const { job, kind, at, thread } of found) {
      const same = job.emailUpdate === kind && job.emailThread === thread;
      // an interview outranks a call; a later email only replaces one of the same kind
      const before = RANK[job.emailUpdate] ?? 0;
      const better = RANK[kind] > before || (RANK[kind] === before && at > (job.emailUpdateAt ?? ""));
      if (same || !better) continue;
      try {
        await saveEmailUpdate(job.id, { kind, at, thread });
        saved += 1;
      } catch {}
    }
    await setState({ checkedAt: Date.now(), needsReconnect: false });
    return { ok: true, saved };
  } catch (error) {
    return { error: error.message };
  } finally {
    running = false;
  }
}
