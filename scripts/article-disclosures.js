(() => {
  const rows = [...document.querySelectorAll(".article-row")];
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce), (max-width: 768px)");
  const states = new Map();
  let active = null;
  let pending = null;
  let generation = 0;

  rows.forEach((row) => {
    const details = row.querySelector("details");
    const body = details?.querySelector(".disclosure-body");
    if (details && body) states.set(row, { row, details, body, overflow: "", animation: null, closing: false });
  });

  function restoreOverflow(state) {
    state.body.style.overflow = state.overflow;
  }

  function finish(state) {
    state.animation?.cancel();
    state.animation = null;
    restoreOverflow(state);
    if (state.closing) {
      state.details.open = false;
      state.closing = false;
      if (active === state) active = null;
      const next = pending;
      pending = null;
      if (next) startOpen(states.get(next));
    } else {
      state.details.open = true;
      if (active !== state) active = state;
    }
  }

  function animate(state, opening) {
    const { body, details } = state;
    const animation = state.animation;
    const currentHeight = animation ? body.getBoundingClientRect().height : (opening ? 0 : body.getBoundingClientRect().height);
    const currentOpacity = animation ? getComputedStyle(body).opacity : (opening ? 0 : getComputedStyle(body).opacity);
    const token = ++generation;
    if (animation) {
      state.animation = null;
      animation.cancel();
    }

    if (reducedMotion.matches || typeof body.animate !== "function") {
      state.closing = !opening;
      details.open = opening;
      finish(state);
      return;
    }

    if (!state.animation) {
      state.overflow = body.style.overflow;
      body.style.overflow = "hidden";
    }
    state.closing = !opening;
    const endHeight = opening ? body.scrollHeight : 0;
    const nextAnimation = body.animate([
      { height: `${currentHeight}px`, opacity: currentOpacity },
      { height: `${endHeight}px`, opacity: opening ? 1 : 0 },
    ], { duration: 260, easing: "ease" });
    state.animation = nextAnimation;
    nextAnimation.addEventListener("finish", () => {
      if (generation !== token || active !== state || state.animation !== nextAnimation) return;
      details.open = opening;
      finish(state);
    }, { once: true });
  }

  function startOpen(state) {
    if (!state) return;
    active = state;
    state.closing = false;
    state.overflow = state.body.style.overflow;
    state.body.style.overflow = "hidden";
    state.body.style.height = "0px";
    state.body.style.opacity = "0";
    state.details.open = true;
    // The opening effect begins from collapsed presentation, then animates to natural size.
    if (reducedMotion.matches || typeof state.body.animate !== "function") {
      state.body.style.height = "";
      state.body.style.opacity = "";
      restoreOverflow(state);
      return;
    }
    const endHeight = state.body.scrollHeight;
    const token = ++generation;
    const animation = state.body.animate([
      { height: "0px", opacity: 0 },
      { height: `${endHeight}px`, opacity: 1 },
    ], { duration: 260, easing: "ease" });
    state.animation = animation;
    animation.addEventListener("finish", () => {
      if (generation !== token || active !== state || state.animation !== animation) return;
      state.animation = null;
      state.body.style.height = "";
      state.body.style.opacity = "";
      restoreOverflow(state);
    }, { once: true });
  }

  function request(row) {
    const state = states.get(row);
    if (!state) return;
    if (active === state) {
      pending = null;
      animate(state, state.closing);
      return;
    }
    pending = row;
    if (active) {
      if (!active.closing) animate(active, false);
      return;
    }
    pending = null;
    startOpen(state);
  }

  reducedMotion.addEventListener?.("change", () => {
    if (!active || !reducedMotion.matches) return;
    const state = active;
    generation++;
    state.animation?.cancel();
    state.animation = null;
    state.details.open = !state.closing;
    state.body.style.height = "";
    state.body.style.opacity = "";
    finish(state);
  });

  rows.forEach((row) => {
    const state = states.get(row);
    const summary = state?.details.querySelector("summary");
    if (!summary) return;
    summary.addEventListener("click", (event) => {
      event.preventDefault();
      request(row);
    });
    row.addEventListener("click", (event) => {
      if (event.target.closest("a, button, input, select, textarea, summary, [role=button]")) return;
      request(row);
    });
  });
})();
