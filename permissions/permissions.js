// One-time permission for "+ Add a job from a link" (see lib/job-from-link.js).
import { READ_PAGES } from "../lib/job-from-link.js";

const button = document.getElementById("allow");
const status = document.getElementById("status");

async function done() {
  button.hidden = true;
  status.textContent = "All set. Go back to your Saved Jobs page and press Add again.";
  setTimeout(() => window.close(), 2500);
}

if (await chrome.permissions.contains(READ_PAGES)) done();

button.addEventListener("click", async () => {
  // Must run right from the click: Chrome only asks during a click.
  const granted = await chrome.permissions.request(READ_PAGES);
  if (granted) done();
  else status.textContent = "Not allowed. Jobs you add by link will use the details in the link instead.";
});
