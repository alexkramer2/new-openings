// Runs on the New Openings website (a content script; see manifest.json).
// Lets the website use a few extension features, since web pages can't open
// the extension's own pages themselves.
//
// The page sends:  window.postMessage({ source: "new-openings-site", type: "open-quiz" }, origin)
//                  window.postMessage({ source: "new-openings-site", type: "opened-job", jobId }, origin)
//                  window.postMessage({ source: "new-openings-site", type: "add-job-link", url, guess, requestId }, origin)
//                    → answers with { source: "new-openings-extension", type: "add-job-link-result", requestId, result }
//                  window.postMessage({ source: "new-openings-site", type: "gmail-status" | "gmail-connect" | "gmail-disconnect" | "gmail-check", requestId }, origin)
//                    → answers with { source: "new-openings-extension", type: "<type>-result", requestId, result }
// This script marks the page so it knows the extension is installed:
//   <html data-extension="installed">  plus a "new-openings-extension" event.

const ALLOWED = new Set(["open-quiz", "opened-job"]);
const ASKS = new Set(["gmail-status", "gmail-connect", "gmail-disconnect", "gmail-check"]);

window.addEventListener("message", (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const { source, type, jobId, url, guess, requestId } = event.data ?? {};
  if (source !== "new-openings-site") return;

  // "+ Add a job from a link": the extension reads the page and answers back.
  if (type === "add-job-link" && typeof url === "string") {
    const safeGuess = {
      title: String(guess?.title ?? "").slice(0, 200),
      company: String(guess?.company ?? "").slice(0, 200),
      source: String(guess?.source ?? "").slice(0, 100)
    };
    chrome.runtime.sendMessage({ type, url: url.slice(0, 2000), guess: safeGuess }, (result) => {
      window.postMessage(
        { source: "new-openings-extension", type: "add-job-link-result", requestId, result: result ?? { error: "failed" } },
        location.origin
      );
    });
    return;
  }

  // Gmail (Settings page and the bell): status, connect, disconnect, check now.
  if (ASKS.has(type)) {
    chrome.runtime.sendMessage({ type }, (result) => {
      window.postMessage(
        { source: "new-openings-extension", type: `${type}-result`, requestId, result: result ?? { error: "failed" } },
        location.origin
      );
    });
    return;
  }

  if (!ALLOWED.has(type)) return;
  chrome.runtime.sendMessage({ type, jobId: typeof jobId === "string" ? jobId.slice(0, 300) : undefined });
});

document.documentElement.dataset.extension = "installed";
window.dispatchEvent(new Event("new-openings-extension"));
