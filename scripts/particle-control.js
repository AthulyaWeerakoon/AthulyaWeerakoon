(() => {
  const particleLayer = document.getElementById("particle-layer");
  const particleReducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce), (max-width: 768px)");
  let particleTimer = null;
  let activePreset = null;
  let pageHidden = false;

  function clearParticles() {
    if (particleLayer) particleLayer.replaceChildren();
  }

  function stopParticleLoop(clear = true) {
    if (particleTimer !== null) clearInterval(particleTimer);
    particleTimer = null;
    if (clear) clearParticles();
  }

  function spawnParticle(preset) {
    if (!particleLayer) return;
    const particle = document.createElement("div");
    Object.assign(particle.style, preset.style);

    const size = Math.pow(Math.random(), preset.sizeDistributionSkew) * preset.randomSize + preset.baseSize;
    particle.style.transform = `scale(${size})`;
    particle.style.left = `${Math.random() * (window.innerWidth + Math.abs(preset.translateXOffset) + Math.abs(preset.translateXRandom) / 2) + Math.min(0, -preset.translateXOffset - Math.abs(preset.translateXRandom / 2))}px`;
    particle.style.opacity = String(preset.baseOpacity * size / (preset.baseSize + preset.randomSize));
    particleLayer.appendChild(particle);

    const duration = preset.durationMultiplier * (3000 + (1.5 - size) * 2000);
    const start = performance.now();
    const xError = (0.5 - Math.random()) * preset.translateXRandom;
    const yError = (0.5 - Math.random()) * preset.translateYRandom;
    function animateFrame(time) {
      if (!particle.isConnected || pageHidden) {
        particle.remove();
        return;
      }
      const progress = Math.min((time - start) / duration, 1);
      const y = progress * (preset.translateYOffset + yError);
      const x = progress * (preset.translateXOffset + xError);
      particle.style.transform = `scale(${size}) translateX(${x}px) translateY(${y}px)`;
      if (progress < 1) requestAnimationFrame(animateFrame);
      else particle.remove();
    }
    requestAnimationFrame(animateFrame);
  }

  function updateParticles() {
    if (!activePreset || pageHidden || theme === "normal") return;
    const expected = activePreset.frequency * (particleReducedMotionQuery.matches ? 0.1 : 1) / 1000;
    const duplicates = Math.floor(expected) + (Math.random() < (expected % 1) ? 1 : 0);
    for (let i = 0; i < duplicates; i += 1) spawnParticle(activePreset);
  }

  // Keep the original 1 ms emission cadence; existing particles finish across weather changes.
  function ensureParticleLoop() {
    if (particleTimer !== null || !particleLayer || pageHidden) return;
    particleTimer = setInterval(updateParticles, 1);
  }

  function updatePreset(weather) {
    activePreset = weather === "normal" ? null : allParticles[weather] || null;
    if (activePreset) ensureParticleLoop();
    else stopParticleLoop(false);
  }

  window.addEventListener("themechange", (event) => {
    updatePreset(event.detail?.theme || theme);
  });
  window.addEventListener("pagehide", () => {
    pageHidden = true;
    stopParticleLoop();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      pageHidden = false;
      updatePreset(theme);
      ensureParticleLoop();
    }
  });

  updatePreset(theme);
})();
