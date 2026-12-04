// Gmail: finds replies from companies you applied to, entirely in your browser.
//
// Your browser asks Google for a short-lived, read-only Gmail token (Google's
// own pop-up), searches your inbox for each Applied job's company, and sorts
// what it finds by its wording. Only the result leaves the browser: the kind
// of update ("call" or "interview"), its date and the Gmail conversation id.
// No email text is saved anywhere.
import { GOOGLE_CLIENT_ID } from "./config.js";
import { findUpdatesWithToken } from "./gmail-search.js";

export { classify } from "./gmail-search.js";

const SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const TOKEN_KEY = "gmailToken"; // sessionStorage: { token, expiresAt } (gone when the browser closes)
const CONNECTED_KEY = "gmailConnected"; // localStorage: "1" once connected on this browser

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

// Checks every Applied job with a company. Returns [{ job, kind, at, thread }].
export async function findUpdates(jobs, token) {
  const found = await findUpdatesWithToken(jobs, token);
  write(localStorage, "gmailCheckedAt", String(Date.now()));
  return found;
}

export const lastChecked = () => Number(read(localStorage, "gmailCheckedAt") ?? 0);

export const threadLink = (thread) => `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(thread)}`;
