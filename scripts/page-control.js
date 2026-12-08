const introToggle = document.querySelector(".intro-toggle");
const introExpanded = document.getElementById("intro-expanded");
const articleCards = Array.from(document.querySelectorAll("[data-article]"));
const articlesSeeMore = document.getElementById("articles-see-more");
const articlesSeparator = document.getElementById("articles-separator");
const weatherButtons = Array.from(document.querySelectorAll(".weather-btn"));
const weatherPanel = document.getElementById("weather-panel");
const weatherPanelToggle = document.getElementById("weather-panel-toggle");

let visibleArticleCount = 5;
let isArticleRevealRunning = false;
let introAnimation = null;

function updateIntroToggle() {
  if (!introToggle || !introExpanded) return;

  const isExpanded = introToggle.getAttribute("aria-expanded") === "true";
  introToggle.setAttribute("aria-expanded", String(!isExpanded));
  introToggle.querySelector("span").textContent = isExpanded ? "More intro" : "Less intro";

  introAnimation?.cancel();

  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    introExpanded.hidden = isExpanded;
    return;
  }

  if (!isExpanded) {
    introExpanded.hidden = false;
  }

  const startHeight = isExpanded ? introExpanded.getBoundingClientRect().height : 0;
  const endHeight = isExpanded ? 0 : introExpanded.scrollHeight;
  const paragraphs = Array.from(introExpanded.querySelectorAll("p"));

  introAnimation = introExpanded.animate(
    [
      {
        height: `${startHeight}px`,
        opacity: isExpanded ? 1 : 0,
        transform: isExpanded ? "translateY(0)" : "translateY(-0.75rem)",
      },
      {
        height: `${endHeight}px`,
        opacity: isExpanded ? 0 : 1,
        transform: isExpanded ? "translateY(-0.75rem)" : "translateY(0)",
      },
    ],
    {
      duration: isExpanded ? 360 : 520,
      easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
    },
  );

  if (!isExpanded) {
    paragraphs.forEach((paragraph, index) => {
      paragraph.animate(
        [
          { opacity: 0, transform: "translateY(0.65rem)" },
          { opacity: 1, transform: "translateY(0)" },
        ],
        {
          duration: 380,
          delay: 100 + index * 55,
          easing: "ease-out",
          fill: "both",
        },
      );
    });
  }

  introAnimation.addEventListener("finish", () => {
    if (isExpanded) {
      introExpanded.hidden = true;
    }
    introAnimation = null;
  });
}

function renderArticles() {
  articleCards.forEach((card, index) => {
    card.classList.toggle("article-hidden", index >= visibleArticleCount);
    card.classList.remove("article-revealing", "article-visible");
    card.style.transitionDelay = "";
  });

  if (articlesSeparator) {
    articlesSeparator.hidden = articleCards.length <= 5 || visibleArticleCount >= articleCards.length;
    articlesSeparator.classList.remove("is-exiting");
  }
}

function revealMoreArticles() {
  if (isArticleRevealRunning) return;

  const start = visibleArticleCount;
  const nextVisibleCount = Math.min(visibleArticleCount + 5, articleCards.length);
  const cardsToReveal = articleCards.slice(start, nextVisibleCount);

  if (cardsToReveal.length === 0) return;

  isArticleRevealRunning = true;
  visibleArticleCount = nextVisibleCount;

  cardsToReveal.forEach((card, index) => {
    card.classList.remove("article-hidden");
    card.classList.add("article-revealing");
    card.style.transitionDelay = `${index * 120}ms`;

    requestAnimationFrame(() => {
      card.classList.add("article-visible");
    });
  });

  cardsToReveal.forEach((card, index) => {
    window.setTimeout(() => {
      card.classList.remove("article-revealing", "article-visible");
      card.style.transitionDelay = "";
      if (index === cardsToReveal.length - 1) {
        isArticleRevealRunning = false;
      }
    }, 820 + index * 120);
  });

  if (articlesSeparator && visibleArticleCount >= articleCards.length) {
    const exitDelay = 720 + Math.max(cardsToReveal.length - 1, 0) * 120;

    window.setTimeout(() => {
      articlesSeparator.classList.add("is-exiting");
    }, exitDelay);

    window.setTimeout(() => {
      articlesSeparator.hidden = true;
      articlesSeparator.classList.remove("is-exiting");
    }, exitDelay + 380);
  }
}

function renderWeatherButtons() {
  weatherButtons.forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.weather === theme));
  });
}

function setWeatherPanelOpen(isOpen) {
  if (!weatherPanel || !weatherPanelToggle) return;
  const content = document.getElementById("weather-panel-content");
  if (content && !isOpen && content.contains(document.activeElement)) {
    weatherPanelToggle.focus();
  }
  weatherPanel.classList.toggle("is-open", isOpen);
  weatherPanelToggle.setAttribute("aria-expanded", String(isOpen));
  weatherPanelToggle.setAttribute(
    "aria-label",
    isOpen ? "Close weather controls" : "Open weather controls",
  );
  if (content) {
    content.inert = !isOpen;
    content.setAttribute("aria-hidden", String(!isOpen));
  }
}

if (introToggle) {
  introToggle.addEventListener("click", updateIntroToggle);
}

if (articlesSeeMore) {
  articlesSeeMore.addEventListener("click", () => {
    revealMoreArticles();
  });
}

weatherButtons.forEach((button) => {
  button.addEventListener("click", () => {
    theme = button.dataset.weather;
    localStorage.setItem("theme", theme);
    updateModeAndTheme(false);
  });
});

if (weatherPanel && weatherPanelToggle) {
  weatherPanelToggle.addEventListener("click", () => {
    setWeatherPanelOpen(weatherPanelToggle.getAttribute("aria-expanded") !== "true");
  });

  document.addEventListener("pointerdown", (event) => {
    if (!weatherPanel.contains(event.target)) {
      setWeatherPanelOpen(false);
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      setWeatherPanelOpen(false);
    }
  });
}

window.addEventListener("themechange", renderWeatherButtons);

window.lucide?.createIcons();
renderArticles();
renderWeatherButtons();
