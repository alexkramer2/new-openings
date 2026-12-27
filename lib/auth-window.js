// Google's sign-in window, shared by sign-in (account.js) and Gmail (gmail.js).
//
// Chrome allows one of these at a time. If an earlier window was left open
// (often hidden behind Chrome), every new try fails with "Only one web auth flow
// is allowed at a time". So a new click closes the old window and starts again.
//
// storage.session "authWindow": the id of the window that's open, kept there
// because the background worker can restart while it's open.
const BUSY = /only one web auth flow/i;
const RETRIES = 10;
const PAUSE = 300;

export const isBusy = (error) => BUSY.test(error?.message ?? "");

async function closeOldWindow() {
  const { authWindow } = await chrome.storage.session.get("authWindow");
  if (authWindow == null) return;
  await chrome.storage.session.remove("authWindow");
  await chrome.windows.remove(authWindow).catch(() => {}); // already closed
}

export async function openAuthWindow({ url, interactive }) {
  if (!interactive) return chrome.identity.launchWebAuthFlow({ url, interactive });

  await closeOldWindow();
  let opened = null;
  const remember = (window) => {
    if (opened != null || window.type !== "popup") return;
    opened = window.id;
    chrome.storage.session.set({ authWindow: opened });
  };
  chrome.windows.onCreated.addListener(remember);
  try {
    // Chrome needs a moment to let go of the old window, or a quiet Gmail
    // renewal may be finishing, so try a few times.
    for (let attempt = 0; ; attempt++) {
      try {
        return await chrome.identity.launchWebAuthFlow({ url, interactive });
      } catch (error) {
        if (!isBusy(error)) throw error;
        if (attempt >= RETRIES) {
          throw new Error("another Google window is still open. Close it, or quit and reopen Chrome, then try again.");
        }
        await new Promise((resolve) => setTimeout(resolve, PAUSE));
      }
    }
  } finally {
    chrome.windows.onCreated.removeListener(remember);
    const { authWindow } = await chrome.storage.session.get("authWindow");
    if (opened != null && authWindow === opened) await chrome.storage.session.remove("authWindow");
  }
}
