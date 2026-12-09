import { seedSampleJobs, updateBadge } from "./lib/store.js";
import { checkForJobs } from "./lib/checker.js";
import { signIn, savePendingJob, SITE_URL, getAccount, syncProfile } from "./lib/account.js";
import { recordOpenedJob, markAppliedFromPage } from "./lib/applied.js";
import { addJobFromLink } from "./lib/job-from-link.js";
import { checkRemovedJobs } from "./lib/removed-check.js";
import { checkGmail, connectGmail, disconnectGmail, gmailStatus } from "./lib/gmail.js";

const ALARM = "check-jobs";

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await seedSampleJobs();
  await updateBadge();
  chrome.alarms.create(ALARM, { periodInMinutes: 60 });
  // First install: open the start-up quiz in its own tab.
  if (reason === chrome.runtime.OnInstalledReason.INSTALL) {
    chrome.tabs.create({ url: chrome.runtime.getURL("quiz/quiz.html") });
  }
  checkAll();
});

// New jobs first, then whether saved postings have been taken down
// (one after the other, since both keep counts in the same storage), then Gmail.
async function checkAll(options) {
  try {
    return await checkForJobs(options);
  } finally {
    checkRemovedJobs(options)
      .catch(() => {})
      .then(() => checkGmail())
      .catch(() => {});
  }
}

const GMAIL = {
  "gmail-status": () => gmailStatus(),
  "gmail-connect": () => connectGmail(),
  "gmail-disconnect": () => disconnectGmail(),
  "gmail-check": () => checkGmail({ force: true })
};

chrome.runtime.onStartup.addListener(async () => {
  await updateBadge();
  checkAll();
});

// Every hour: each service runs only if it's due (see lib/checker.js).
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) checkAll();
});

// "Check now" from the popup, or the quiz finishing with new answers.
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "check-now") {
    syncProfile(); // the quiz may have a new school
    checkAll({ force: true }).then(sendResponse, (error) => sendResponse({ error: error.message }));
    return true; // keep the channel open for the async reply
  }
  // "Retake Quiz" on the website's Settings page (sent by lib/site-bridge.js).
  if (message?.type === "open-quiz") {
    chrome.tabs.create({ url: chrome.runtime.getURL("quiz/quiz.html?edit") });
    return;
  }
  // A job's link was opened (popup or website): helps match the application later.
  if (message?.type === "opened-job" && message.jobId) {
    recordOpenedJob(message.jobId);
    return;
  }
  // An application site showed "application submitted" (lib/apply-detector.js).
  if (message?.type === "application-submitted") {
    getAccount().then((account) => account && markAppliedFromPage(message));
    return;
  }
  // Gmail on the website's Settings page and bell (sent by lib/site-bridge.js).
  if (GMAIL[message?.type]) {
    GMAIL[message.type]().then(sendResponse, (error) => sendResponse({ error: error.message }));
    return true;
  }
  // "+ Add a job from a link" on the website (sent by lib/site-bridge.js).
  if (message?.type === "add-job-link") {
    addJobFromLink(message.url, message.guess).then(sendResponse, () => sendResponse({ error: "failed" }));
    return true;
  }
  // "Sign in with Google" in the popup. Runs here because the popup closes
  // when Google's sign-in window opens.
  if (message?.type === "sign-in") {
    finishSignIn().then(sendResponse, (error) => sendResponse({ error: error.message }));
    return true;
  }
});

async function finishSignIn() {
  await chrome.storage.local.remove("signInError");
  try {
    await signIn();
    syncProfile();
    const saved = await savePendingJob();
    // Show them their list, with the job they just saved on it.
    if (saved) chrome.tabs.create({ url: SITE_URL });
    return { ok: true };
  } catch (error) {
    // Closing Google's window counts as cancelling, not an error worth showing.
    const cancelled = /did not approve|canceled|cancelled|closed/i.test(error.message);
    if (!cancelled) await chrome.storage.local.set({ signInError: error.message });
    return { error: error.message };
  }
}
