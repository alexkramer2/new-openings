// Keeps the side menu (Saved Jobs / Uploads / Settings and your name) in the
// same spot on screen while the page scrolls: it's "sticky" at exactly the
// height where it starts, so it never moves. Measured here because the logo
// above it shrinks on narrower windows.
(() => {
  const menu = document.querySelector(".menu");
  if (!menu) return;
  const place = () => {
    menu.style.removeProperty("--menu-top");
    const top = menu.getBoundingClientRect().top + window.scrollY;
    menu.style.setProperty("--menu-top", `${Math.round(top)}px`);
  };
  place();
  window.addEventListener("resize", place);
  window.addEventListener("load", place);
})();
