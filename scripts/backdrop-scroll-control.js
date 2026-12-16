let fullHeight = 0;
let windowHeight = 0;
let scrollTop = 0;
let framePending = false;
const backdropReducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce), (max-width: 768px)");
const backgroundLayers = [backgroundImg1, backgroundImg2, backgroundImg3, backgroundImg4, backgroundImg5];
const initialBottom = backgroundLayers.map((layer) => layer?.style.bottom || "");

function updateDisplayAttributes() {
  fullHeight = Math.max(
    document.body.scrollHeight,
    document.documentElement.scrollHeight,
    document.body.offsetHeight,
    document.documentElement.offsetHeight,
    document.body.clientHeight,
    document.documentElement.clientHeight,
  );
  windowHeight = window.innerHeight || document.documentElement.clientHeight;
  scrollTop = window.scrollY || document.documentElement.scrollTop;
}

// Each layer uses its own parallax rate and offset to preserve the existing depth effect.
function updateBackgroundScroll() {
  framePending = false;
  if (backdropReducedMotionQuery.matches) {
    backgroundLayers.forEach((layer, index) => {
      if (layer) layer.style.bottom = initialBottom[index];
    });
    return;
  }

  updateDisplayAttributes();
  const scrollableHeight = fullHeight - windowHeight;
  const scrollPercent = scrollableHeight > 0 ? (scrollTop / scrollableHeight) * 100 : 0;
  const offsets = [
    Math.min(scrollPercent - 100, 0),
    Math.min(0.75 * scrollPercent - 75, 0),
    Math.min(0.5 * scrollPercent - 50, 0) + 5,
    Math.min(0.25 * scrollPercent - 25, 0),
    Math.min(0.1 * scrollPercent - 10, 0) + 15,
  ];
  backgroundLayers.forEach((layer, index) => {
    if (layer) layer.style.bottom = `${offsets[index]}%`;
  });
}

function requestBackgroundUpdate() {
  if (framePending) return;
  framePending = true;
  requestAnimationFrame(updateBackgroundScroll);
}

updateDisplayAttributes();
window.addEventListener("resize", requestBackgroundUpdate);
window.addEventListener("scroll", requestBackgroundUpdate, { passive: true });
backdropReducedMotionQuery.addEventListener?.("change", requestBackgroundUpdate);
requestBackgroundUpdate();
