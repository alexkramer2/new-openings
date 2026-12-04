// Talking to the New Openings extension from the website (through the
// extension's lib/site-bridge.js, which runs on this site).
export const hasExtension = () => document.documentElement.dataset.extension === "installed";

// Sends { type, ...payload } and waits for "<type>-result". Resolves with the
// extension's answer, or null if there's no extension or no answer in time.
export function askExtension(type, payload = {}, timeout = 25000) {
  if (!hasExtension()) return Promise.resolve(null);
  const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      window.removeEventListener("message", onAnswer);
      resolve(null);
    }, timeout);
    function onAnswer(event) {
      if (event.source !== window || event.origin !== location.origin) return;
      const data = event.data ?? {};
      if (data.source !== "new-openings-extension" || data.type !== `${type}-result` || data.requestId !== requestId) return;
      clearTimeout(timer);
      window.removeEventListener("message", onAnswer);
      resolve(data.result ?? null);
    }
    window.addEventListener("message", onAnswer);
    window.postMessage({ source: "new-openings-site", type, requestId, ...payload }, location.origin);
  });
}

// The extension's Gmail status: { connected, checkedAt, needsReconnect, ready },
// or null without the extension (or an older one that doesn't do Gmail).
export async function extensionGmail() {
  const status = await askExtension("gmail-status", {}, 4000);
  return status && "connected" in status ? status : null;
}
