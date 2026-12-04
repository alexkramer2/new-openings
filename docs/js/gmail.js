// Gmail: finds replies from companies you applied to, entirely in your browser.
//
// Your browser asks Google for a short-lived, read-only Gmail token (Google's
// own pop-up), searches your inbox for each Applied job's company, and sorts
// what it finds by its wording. Only the result leaves the browser: the kind
// of update ("call" or "interview"), its date and the Gmail conversation id.
// No email text is saved anywhere.
import { GOOGLE_CLIENT_ID } from "./config.js";

const SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const TOKEN_KEY = "gmailToken"; // sessionStorage: { token, expiresAt } (gone when the browser closes)
const CONNECTED_KEY = "gmailConnected"; // localStorage: "1" once connected on this browser
const API = "https://gmail.googleapis.com/gmail/v1/users/me";

export const gmailReady = Boolean(GOOGLE_CLIENT_ID);

const read = (store, key) => {
  try {
    return store.getItem(key);
  } catch {
    return null;
  }
};
const write = (store, key, value) => {
  try {
    if (value == null) store.removeItem(key);
    else store.setItem(key, value);
  } catch {}
};

export const isConnected = () => read(localStorage, CONNECTED_KEY) === "1";

// A token that's still good for at least a minute, or null.
export function savedToken() {
  try {
    const saved = JSON.parse(read(sessionStorage, TOKEN_KEY) ?? "null");
    return saved && saved.expiresAt - 60000 > Date.now() ? saved.token : null;
  } catch {
    return null;
  }
}

let gisLoading = null;
function loadGoogle() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  gisLoading ??= new Promise((resolve, reject) => {
    const script = Object.assign(document.createElement("script"), {
      src: "https://accounts.google.com/gsi/client",
      async: true
    });
    script.onload = resolve;
    script.onerror = () => reject(new Error("Google’s sign-in couldn’t load."));
    document.head.append(script);
  });
  return gisLoading;
}

// Must run from a click: opens Google's pop-up (it closes on its own when
// you've already allowed it). Resolves with a token.
export async function connect(email) {
  if (!gmailReady) throw new Error("Gmail isn’t set up yet.");
  await loadGoogle();
  return new Promise((resolve, reject) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: SCOPE,
      prompt: "",
      login_hint: email || undefined,
      callback: (response) => {
        if (response.error || !google.accounts.oauth2.hasGrantedAllScopes(response, SCOPE)) {
          reject(new Error(response.error_description || "Gmail access wasn’t allowed."));
          return;
        }
        write(
          sessionStorage,
          TOKEN_KEY,
          JSON.stringify({ token: response.access_token, expiresAt: Date.now() + Number(response.expires_in) * 1000 })
        );
        write(localStorage, CONNECTED_KEY, "1");
        resolve(response.access_token);
      },
      error_callback: (error) => reject(new Error(error?.type === "popup_closed" ? "closed" : "Google’s pop-up was blocked or closed."))
    });
    client.requestAccessToken();
  });
}

export async function disconnect() {
  const token = savedToken();
  write(sessionStorage, TOKEN_KEY, null);
  write(localStorage, CONNECTED_KEY, null);
  write(localStorage, "gmailCheckedAt", null);
  if (token) {
    try {
      await loadGoogle();
      google.accounts.oauth2.revoke(token, () => {});
    } catch {}
  }
}

// ---------- Reading and sorting ----------

const JOB_BOARDS = [
  "linkedin.com", "indeed.com", "glassdoor.com", "ziprecruiter.com", "joinhandshake.com",
  "themuse.com", "adzuna.com", "monster.com", "simplyhired.com", "wellfound.com"
];

const AUTO_REPLY = /thank you for (?:applying|your application|your interest)|we(?:'ve| have)? received your application|application (?:received|confirmation)|thanks for applying/i;
const REJECTED = /unfortunately|not (?:be )?moving forward|other candidates|decided not to|regret to|no longer under consideration|position has been filled/i;
const INTERVIEW = /\binterview(?:s|ing)?\b|\bon-?site\b|final round|panel interview|meet (?:with )?the team/i;
const CALL = /phone screen|screening call|(?:quick|brief|short|intro(?:ductory)?|phone|video) (?:call|chat)|\bcall\b|schedule (?:a|some) time|your availability|available (?:for|to) (?:a )?(?:call|chat|talk)|calendly|set up a time|speak with you|connect with you/i;

const RANK = { call: 1, interview: 2 };

// "Hallmark Cards, Inc." → ["hallmark", "cards"]
function companyWords(company) {
  return String(company)
    .toLowerCase()
    .replace(/[^a-z0-9& ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !["inc", "llc", "ltd", "corp", "corporation", "company", "the", "and"].includes(w));
}

// What a message says, or null if it's not a call / interview update.
export function classify(text) {
  if (AUTO_REPLY.test(text) || REJECTED.test(text)) return null;
  if (INTERVIEW.test(text)) return "interview";
  if (CALL.test(text)) return "call";
  return null;
}

async function gmail(path, token) {
  const response = await fetch(`${API}/${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (response.status === 401) throw new Error("expired");
  if (!response.ok) throw new Error(`Gmail answered ${response.status}`);
  return response.json();
}

const day = (iso) => new Date(iso).toISOString().slice(0, 10).replace(/-/g, "/");

// The most advanced update for one job since you applied, or null.
async function updateFor(job, token) {
  const words = companyWords(job.company);
  if (!words.length) return null;
  const since = job.appliedAt || job.savedAt;
  const query = [
    `"${job.company.replace(/"/g, "")}"`,
    since ? `after:${day(since)}` : "newer_than:120d",
    `(interview OR call OR "phone screen" OR availability OR schedule OR calendly OR chat)`,
    "-category:promotions -category:social",
    ...JOB_BOARDS.map((site) => `-from:${site}`)
  ].join(" ");
  const list = await gmail(`messages?maxResults=10&q=${encodeURIComponent(query)}`, token);

  let best = null;
  for (const { id } of list.messages ?? []) {
    const message = await gmail(
      `messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=List-Unsubscribe`,
      token
    );
    const header = (name) => message.payload?.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? "";
    if (header("list-unsubscribe")) continue; // newsletters and job alerts
    // the company has to be in who it's from or the subject line
    const fromAndSubject = `${header("from")} ${header("subject")}`.toLowerCase();
    if (!words.some((w) => fromAndSubject.includes(w))) continue;
    const kind = classify(`${header("subject")} ${message.snippet ?? ""}`);
    if (!kind) continue;
    const at = new Date(Number(message.internalDate)).toISOString();
    if (!best || RANK[kind] > RANK[best.kind] || (RANK[kind] === RANK[best.kind] && at > best.at)) {
      best = { kind, at, thread: message.threadId };
    }
  }
  return best;
}

// Checks every Applied job with a company. Returns [{ job, kind, at, thread }].
export async function findUpdates(jobs, token) {
  const found = [];
  for (const job of jobs.filter((j) => j.status === "applied" && j.company).slice(0, 30)) {
    const update = await updateFor(job, token);
    if (update) found.push({ job, ...update });
  }
  write(localStorage, "gmailCheckedAt", String(Date.now()));
  return found;
}

export const lastChecked = () => Number(read(localStorage, "gmailCheckedAt") ?? 0);

export const threadLink = (thread) => `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(thread)}`;
