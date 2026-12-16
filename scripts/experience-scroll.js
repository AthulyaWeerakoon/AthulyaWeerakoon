(function () {
  const timeline = document.querySelector("[data-experience-timeline]");
  const entries = Array.from(document.querySelectorAll("[data-experience-entry]"));

  if (!timeline || entries.length === 0) return;

  timeline.classList.add("is-scroll-enhanced");

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce), (max-width: 768px)");
  let framePending = false;

  function clamp(value) {
    return Math.min(1, Math.max(0, value));
  }

  function markerCenter(entry) {
    const marker = entry.querySelector(".experience-marker");
    const rect = marker.getBoundingClientRect();
    return window.scrollY + rect.top + rect.height / 2;
  }

  function renderTimeline() {
    framePending = false;

    const markerCenters = entries.map(markerCenter);
    entries.forEach((entry, index) => {
      const line = entry.querySelector(".experience-line");
      if (line) {
        const rect = line.getBoundingClientRect();
        const lineTop = window.scrollY + rect.top;
        const nextCenter = markerCenters[index + 1];
        line.style.bottom = "auto";
        line.style.height = nextCenter ? `${Math.max(0, nextCenter - lineTop)}px` : "0px";
      }
    });

    if (reducedMotion.matches) {
      entries.forEach((entry) => {
        entry.style.setProperty("--marker-progress", 1);
        entry.style.setProperty("--title-progress", 1);
        entry.style.setProperty("--details-progress", 1);
        entry.style.setProperty("--line-progress", 1);
      });
      return;
    }

    const revealFront = window.scrollY + window.innerHeight * 0.72;

    entries.forEach((entry, index) => {
      const center = markerCenters[index];
      const nextCenter = markerCenters[index + 1];
      const line = entry.querySelector(".experience-line");
      const lineRect = line?.getBoundingClientRect();
      const lineTop = lineRect ? window.scrollY + lineRect.top : center;
      if (line) {
        line.style.bottom = "auto";
        line.style.height = nextCenter ? `${Math.max(0, nextCenter - lineTop)}px` : "0px";
      }
      const markerProgress = clamp((revealFront - center) / 110);
      const titleProgress = clamp((markerProgress - 0.22) / 0.7);
      const detailsProgress = clamp((revealFront - center - 82) / 190);
      const lineStart = lineTop;
      const lineProgress = nextCenter
        ? clamp((revealFront - lineStart) / Math.max(nextCenter - lineStart, 1))
        : 1;

      entry.style.setProperty("--marker-progress", markerProgress.toFixed(4));
      entry.style.setProperty("--title-progress", titleProgress.toFixed(4));
      entry.style.setProperty("--details-progress", detailsProgress.toFixed(4));
      entry.style.setProperty("--line-progress", lineProgress.toFixed(4));
    });
  }

  function requestRender() {
    if (framePending) return;
    framePending = true;
    window.requestAnimationFrame(renderTimeline);
  }

  window.addEventListener("scroll", requestRender, { passive: true });
  window.addEventListener("resize", requestRender);
  reducedMotion.addEventListener?.("change", requestRender);

  if ("ResizeObserver" in window) {
    new ResizeObserver(requestRender).observe(timeline);
  }

  requestRender();
})();
