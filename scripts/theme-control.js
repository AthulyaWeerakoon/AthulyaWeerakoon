// Updates fog colour.
function updateFog(isSlowTransition) {
  const colour = getComputedStyle(html).getPropertyValue("--fog").trim();
  const intensity = getComputedStyle(html).getPropertyValue("--fog-strength").trim();
  const alphaPerLayer = intensity / 500;
  const [r, g, b] = codeToHex(colour);

  fogLayers.forEach((layer) => {
    layer.style.transition = isSlowTransition
      ? "background-color 5s ease"
      : "background-color 0.2s ease";
    layer.style.backgroundColor = `rgba(${r}, ${g}, ${b}, ${alphaPerLayer})`;
  });
}

function updateBackground(isSlowTransition) {
  let blendFraction = 0.2;
  const brightness = getComputedStyle(html)
    .getPropertyValue("--background-brightness")
    .trim();

  backgroundImgs.forEach((image) => {
    image.style.transition = isSlowTransition
      ? "filter 5s ease"
      : "filter 0.2s ease";
    const back = getComputedStyle(image).getPropertyValue("--layer-back").trim();
    const front = getComputedStyle(image).getPropertyValue("--layer-front").trim();
    image.style.filter = grayScaleAndRecolourFilter(
      blendColors(front, back, blendFraction),
      brightness,
    );
    blendFraction += 0.2;
  });
}

function switchThemeClass(newTheme) {
  themes.forEach((name) => html.classList.toggle(name, name === newTheme));
}

function updateModeAndTheme(isSlowTransition) {
  if (!themes.includes(theme)) theme = "normal";
  if (mode !== "dark" && mode !== "light") mode = "light";
  switchThemeClass(theme);
  html.classList.toggle("dark", mode === "dark");
  updateBackground(isSlowTransition);
  updateFog(isSlowTransition);
  window.dispatchEvent(new CustomEvent("themechange", { detail: { theme, mode } }));
}

function seasonalThemeForMonth(month) {
  if ([9, 10, 11].includes(month)) return "snow";
  if ([2, 3, 4, 5, 6].includes(month)) return "rain";
  return "normal";
}

function randomSeasonalTheme(month, random = Math.random) {
  const season = seasonalThemeForMonth(month);
  const value = random();
  if (season === "snow") return value < 0.65 ? "snow" : value < 0.85 ? "rain" : "normal";
  if (season === "rain") return value < 0.55 ? "rain" : value < 0.95 ? "normal" : "snow";
  return value < 0.60 ? "normal" : value < 0.95 ? "rain" : "snow";
}

function setAutomaticTheme(nextTheme) {
  if (!themes.includes(nextTheme) || nextTheme === theme) return;
  theme = nextTheme;
  updateModeAndTheme(true);
}

function readPreference(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function savePreference(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage may be unavailable; the in-memory choice still applies.
  }
}

// Load persisted mode, but derive weather from the current month on every page load.
function initTheme() {
  const savedMode = readPreference("mode");
  const systemMode = window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
  mode = savedMode === "dark" || savedMode === "light" ? savedMode : systemMode;

  theme = seasonalThemeForMonth(new Date().getMonth());
  updateModeAndTheme(false);
  window.setInterval(() => setAutomaticTheme(randomSeasonalTheme(new Date().getMonth())), 30000);
  init = false;
}

function toggleMode() {
  mode = mode === "dark" ? "light" : "dark";
  savePreference("mode", mode);
  updateModeAndTheme(false);
}

initTheme();
themeToggle?.addEventListener("click", toggleMode);
