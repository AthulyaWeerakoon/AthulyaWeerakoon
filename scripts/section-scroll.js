const navLinks = Array.from(document.querySelectorAll('.topnav a[href^="#"]'));
const sections = Array.from(document.querySelectorAll('main section[id], footer[id]'));
const topbar = document.querySelector(".topbar");
const navToggle = document.querySelector(".nav-toggle");
const navigation = document.getElementById("primary-navigation");
const navMobileQuery = window.matchMedia("(max-width: 768px)");

document.documentElement.classList.replace("no-js", "js");

function setMenuOpen(isOpen, { restoreFocus = false, focusFirstLink = false } = {}) {
  if (!topbar || !navToggle || !navigation) return;
  const open = isOpen && navMobileQuery.matches;
  const focusWasInNavigation = navigation.contains(document.activeElement);
  topbar.classList.toggle("nav-open", open);
  navToggle.setAttribute("aria-expanded", String(open));
  navToggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
  navigation.inert = navMobileQuery.matches && !open;

  if (open && focusFirstLink) navLinks[0]?.focus();
  else if (restoreFocus || (!open && navMobileQuery.matches && focusWasInNavigation)) navToggle.focus();
  updateNavVisibility();
}

function updateNavHighlight() {
  let activeId = sections[0]?.id;
  sections.forEach((section) => {
    if (section.getBoundingClientRect().top <= window.innerHeight * 0.35) {
      activeId = section.id;
    }
  });

  navLinks.forEach((link) => {
    const current = link.getAttribute("href") === `#${activeId}`;
    link.classList.toggle("active", current);
    if (current) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  });
}

function hasPassedFirstView() {
  const viewportHeight = window.innerHeight;
  const hero = document.getElementById("about");
  const threshold = hero ? Math.max(viewportHeight, hero.getBoundingClientRect().bottom + window.scrollY) : viewportHeight;
  return window.scrollY >= threshold;
}

function updateNavVisibility() {
  const root = document.documentElement;
  const passedFirstView = hasPassedFirstView();
  const focusedWithinTopbar = !!topbar?.contains(document.activeElement);
  const menuIsOpen = !!topbar?.classList.contains("nav-open");
  root.classList.toggle("scrolled", passedFirstView);
  root.classList.toggle("nav-visible", passedFirstView || focusedWithinTopbar || menuIsOpen);
}

navLinks.forEach((link) => {
  link.addEventListener("click", () => {
    // Preserve native anchor navigation and its hash/history behavior.
    const closingMobileMenu = navMobileQuery.matches && topbar?.classList.contains("nav-open");
    setMenuOpen(false);
    if (closingMobileMenu) {
      requestAnimationFrame(() => navToggle?.focus({ preventScroll: true }));
    }
  });
});

navToggle?.addEventListener("click", (event) => {
  const opening = navToggle.getAttribute("aria-expanded") !== "true";
  setMenuOpen(opening, { focusFirstLink: opening && event.detail === 0 });
});

document.addEventListener("pointerdown", (event) => {
  if (navMobileQuery.matches && topbar?.classList.contains("nav-open") && !topbar.contains(event.target)) {
    setMenuOpen(false);
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && topbar?.classList.contains("nav-open")) {
    setMenuOpen(false, { restoreFocus: true });
  }
});

// Reveal the nav before keyboard users move focus into it. Only redirect the
// initial Tab from the document body; all other sequential navigation stays native.
document.addEventListener("keydown", (event) => {
  if (event.key !== "Tab" || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;

  const navIsHidden = !document.documentElement.classList.contains("nav-visible");
  if (!navIsHidden) return;

  document.documentElement.classList.add("nav-visible");
  if (!event.shiftKey && document.activeElement === document.body) {
    const firstTopbarControl = topbar?.querySelector(".brand, .topbar-actions a, .topbar-actions button, .nav-toggle");
    if (firstTopbarControl) {
      event.preventDefault();
      firstTopbarControl.focus({ preventScroll: true });
      updateNavVisibility();
    }
  }
}, true);

topbar?.addEventListener("focusin", updateNavVisibility);
topbar?.addEventListener("focusout", () => {
  requestAnimationFrame(updateNavVisibility);
});

function handleViewportChange() {
  setMenuOpen(false);
  updateNavHighlight();
  updateNavVisibility();
}

navMobileQuery.addEventListener?.("change", handleViewportChange);
window.addEventListener("resize", handleViewportChange);
window.addEventListener("scroll", () => {
  updateNavHighlight();
  updateNavVisibility();
}, { passive: true });
window.addEventListener("hashchange", updateNavVisibility);
window.addEventListener("pageshow", () => {
  updateNavVisibility();
  requestAnimationFrame(updateNavVisibility);
});
window.addEventListener("load", () => requestAnimationFrame(updateNavVisibility));
const hero = document.getElementById("about");
if (hero && "ResizeObserver" in window) {
  new ResizeObserver(updateNavVisibility).observe(hero);
}
setMenuOpen(false);
updateNavHighlight();
updateNavVisibility();
document.documentElement.classList.add("scroll-controls-ready");
