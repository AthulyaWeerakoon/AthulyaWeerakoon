(function () {
  const elements = Array.from(document.querySelectorAll("[data-scroll-reveal]"));

  if (elements.length === 0) return;

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce), (max-width: 768px)");
  let framePending = false;

  document.documentElement.classList.add("scroll-reveal-active");

  function clamp(value) {
    return Math.min(1, Math.max(0, value));
  }

  function smoothstep(value) {
    return value * value * (3 - 2 * value);
  }

  function documentTop(element) {
    let top = 0;
    let current = element;

    while (current) {
      top += current.offsetTop;
      current = current.offsetParent;
    }

    return top;
  }

  function setProgress(element, progress) {
    const eased = smoothstep(progress);
    const remaining = 1 - eased;
    const effect = element.dataset.scrollReveal;

    let x = 0;
    let y = remaining * 44;
    let scale = 1;

    if (effect === "zoom") {
      y = remaining * 18;
      scale = 0.9 + eased * 0.1;
    } else if (effect === "slide-right") {
      x = remaining * -52;
      y = remaining * 10;
    }

    element.style.setProperty("--reveal-opacity", eased.toFixed(4));
    element.style.setProperty("--reveal-x", `${x.toFixed(2)}px`);
    element.style.setProperty("--reveal-y", `${y.toFixed(2)}px`);
    element.style.setProperty("--reveal-scale", scale.toFixed(4));
  }

  function render() {
    framePending = false;

    if (reducedMotion.matches) {
      elements.forEach((element) => setProgress(element, 1));
      return;
    }

    const revealFront = window.scrollY + window.innerHeight * 0.82;
    const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);

    elements.forEach((element) => {
      const top = documentTop(element);
      const range = Number(element.dataset.scrollRange) || 260;
      const lag = Number(element.dataset.scrollLag) || 0;
      const start = top + lag;
      const end = Math.min(start + range, maxScroll + window.innerHeight * 0.82);
      const compressedStart = Math.min(start, end - Math.min(range, 160));
      const progress = clamp((revealFront - compressedStart) / Math.max(end - compressedStart, 1));

      setProgress(element, progress);
    });
  }

  function requestRender() {
    if (framePending) return;
    framePending = true;
    window.requestAnimationFrame(render);
  }

  window.addEventListener("scroll", requestRender, { passive: true });
  window.addEventListener("resize", requestRender);
  reducedMotion.addEventListener?.("change", requestRender);

  if ("ResizeObserver" in window) {
    const observer = new ResizeObserver(requestRender);
    elements.forEach((element) => observer.observe(element));
  }

  requestRender();
})();
