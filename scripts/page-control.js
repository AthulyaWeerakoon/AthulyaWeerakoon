// Keep biography controller names scoped so this classic script cannot collide with other scripts.
(function bindIntroExpansion() {
  const button = document.querySelector(".intro-toggle");
  const content = document.getElementById("intro-expanded");
  if (!button || !content) return;

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce), (max-width: 768px)");
  let animation = null;
  let transitionToken = 0;
  let targetExpanded = false;

  function commitIntroState(expanded) {
    content.hidden = !expanded;
    button.setAttribute("aria-expanded", String(expanded));
    button.setAttribute("aria-label", expanded ? "Close Athulya Weerakoon’s story" : "Read Athulya Weerakoon’s story");
    animation = null;
  }

  function toggleIntroExpansion() {
    const expanded = !targetExpanded;
    targetExpanded = expanded;
    const token = ++transitionToken;
    // Capture the in-flight rendered values before cancellation so rapid reversals do not jump.
    const currentHeight = content.getBoundingClientRect().height;
    const currentStyle = window.getComputedStyle(content);
    const fromOpacity = currentStyle.opacity;
    const fromTransform = currentStyle.transform === "none" ? "translateY(0)" : currentStyle.transform;
    animation?.cancel();
    animation = null;
    button.setAttribute("aria-expanded", String(expanded));
    button.setAttribute("aria-label", expanded ? "Close Athulya Weerakoon’s story" : "Read Athulya Weerakoon’s story");

    if (expanded) content.hidden = false;
    if (reducedMotion.matches || typeof content.animate !== "function") {
      commitIntroState(expanded);
      return;
    }

    const startHeight = expanded && currentHeight === 0 ? 0 : currentHeight;
    const endHeight = expanded ? content.scrollHeight : 0;
    const fromTransformForAnimation = fromTransform === "matrix(1, 0, 0, 1, 0, 0)" ? "translateY(0)" : fromTransform;
    const nextAnimation = content.animate(
      [
        { height: `${startHeight}px`, opacity: fromOpacity, transform: fromTransformForAnimation },
        { height: `${endHeight}px`, opacity: expanded ? 1 : 0, transform: expanded ? "translateY(0)" : "translateY(-8px)" },
      ],
      { duration: expanded ? 520 : 360, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
    );
    animation = nextAnimation;
    nextAnimation.addEventListener("finish", () => {
      if (token !== transitionToken || animation !== nextAnimation) return;
      if (!expanded) content.hidden = true;
      nextAnimation.cancel();
      animation = null;
    }, { once: true });
  }

  function handleMotionPreferenceChange() {
    if (animation && reducedMotion.matches) {
      ++transitionToken;
      animation.cancel();
      commitIntroState(targetExpanded);
    }
  }

  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-label", "Read Athulya Weerakoon’s story");
  button.addEventListener("click", toggleIntroExpansion);
  reducedMotion.addEventListener?.("change", handleMotionPreferenceChange);
  window.addEventListener("pagehide", () => {
    ++transitionToken;
    animation?.cancel();
    animation = null;
  }, { once: true });
  // Enable the CSS enhancement only after the complete controller is bound.
  document.documentElement.classList.add("bio-enhanced");
})();

const weatherButtons = Array.from(document.querySelectorAll(".weather-btn"));
const weatherPanel = document.getElementById("weather-panel");
const weatherPanelToggle = document.getElementById("weather-panel-toggle");
const weatherContent = document.getElementById("weather-panel-content");
const mobileQuery = window.matchMedia("(max-width: 768px)");

function renderWeatherButtons() {
  weatherButtons.forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.weather === theme));
  });
}

function setWeatherPanelOpen(isOpen, { restoreFocus = false } = {}) {
  if (!weatherPanel || !weatherPanelToggle) return;
  const open = Boolean(isOpen);
  if (open) {
    closeMobileNavigation();
    if (document.querySelector(".huggy-widget.chat-open")) {
      const returnToWeatherToggle = document.activeElement === weatherPanelToggle;
      document.getElementById("huggy-chat-close")?.click();
      if (returnToWeatherToggle) weatherPanelToggle.focus();
    }
  }
  if (!open && weatherContent?.contains(document.activeElement)) {
    restoreFocus = true;
  }
  const wasOpen = weatherPanel.classList.contains("is-open");
  if (open && !wasOpen) weatherPanel.dispatchEvent(new CustomEvent("weather-panel:before-open"));
  if (wasOpen && !open) weatherPanel.dispatchEvent(new CustomEvent("weather-panel:before-close"));
  weatherPanel.classList.toggle("is-open", open);
  if (open !== wasOpen) weatherPanel.dispatchEvent(new CustomEvent("weather-panel:state-change", { detail: { open } }));
  weatherPanelToggle.setAttribute("aria-expanded", String(open));
  weatherPanelToggle.setAttribute(
    "aria-label",
    open ? "Close weather controls" : "Open weather controls",
  );
  if (weatherContent) {
    weatherContent.inert = !open;
    weatherContent.setAttribute("aria-hidden", String(!open));
  }
  if (restoreFocus) {
    if (document.documentElement.classList.contains("scrolled")) weatherPanelToggle.focus();
    else document.querySelector(".brand")?.focus({ preventScroll: true });
  }
}

weatherButtons.forEach((button) => {
  button.addEventListener("click", () => {
    const selectedTheme = button.dataset.weather;
    if (!themes.includes(selectedTheme)) return;
    theme = selectedTheme;
    savePreference("theme", theme);
    updateModeAndTheme(false);
    // Selection deliberately leaves the panel open for further interaction.
  });
});

weatherPanelToggle?.addEventListener("click", () => {
  setWeatherPanelOpen(weatherPanelToggle.getAttribute("aria-expanded") !== "true");
});

document.addEventListener("pointerdown", (event) => {
  if (weatherPanel && !weatherPanel.contains(event.target)) setWeatherPanelOpen(false);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && weatherPanel?.classList.contains("is-open")) {
    setWeatherPanelOpen(false, { restoreFocus: true });
  }
});

function closeMobileNavigation() {
  if (!mobileQuery.matches) return;
  // The navigation controller owns its focus, inert state, and ARIA attributes.
  setMenuOpen(false);
}

window.addEventListener("themechange", renderWeatherButtons);
window.addEventListener("resize", () => {
  if (!mobileQuery.matches) setWeatherPanelOpen(false);
});
setWeatherPanelOpen(false);
renderWeatherButtons();

const weatherScrollObserver = new MutationObserver(() => {
  if (!document.documentElement.classList.contains("scrolled")) setWeatherPanelOpen(false);
});
weatherScrollObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
