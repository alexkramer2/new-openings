// Searching Gmail for replies from companies you applied to, and sorting them
// by their wording. Shared by the website (js/gmail.js) and the extension
// (lib/gmail.js), so both decide the same way. Needs a read-only Gmail token.

const API = "https://gmail.googleapis.com/gmail/v1/users/me";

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
// Each job needs: status, company, and appliedAt or savedAt.
export async function findUpdatesWithToken(jobs, token) {
  const found = [];
  for (const job of jobs.filter((j) => j.status === "applied" && j.company).slice(0, 30)) {
    const update = await updateFor(job, token);
    if (update) found.push({ job, ...update });
  }
  return found;
}

