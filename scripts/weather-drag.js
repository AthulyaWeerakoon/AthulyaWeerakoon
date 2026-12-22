(() => {
  const panel = document.getElementById("weather-panel");
  const toggle = document.getElementById("weather-panel-toggle");
  const root = document.documentElement;
  if (!panel || !toggle || !window.PointerEvent) return;

  const threshold = 5;
  const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  let anchor = null;
  let openOffset = { x: 0, y: 0 };
  let drag = null;
  let suppressNextPointerClick = false;
  let closedBubbleRect = null;
  let collapseTimer = null;
  let collapseToken = 0;
  let collapseTarget = null;
  let fullOpenSize = null;

  const isOpen = () => panel.classList.contains("is-open");
  const view = () => {
    const visual = window.visualViewport;
    return {
      left: visual ? visual.offsetLeft : 0,
      top: visual ? visual.offsetTop : 0,
      width: visual ? visual.width : window.innerWidth,
      height: visual ? visual.height : window.innerHeight,
    };
  };
  const clamp = (value, min, max) => Math.max(min, Math.min(value, Math.max(min, max)));
  const rect = (element) => element.getBoundingClientRect();
  function syncViewportSize() {
    const v = view();
    panel.style.setProperty("--weather-vw", `${v.width}px`);
    panel.style.setProperty("--weather-vh", `${v.height}px`);
  }
  function bounded(x, y, width, height) {
    const v = view();
    return {
      x: clamp(x, v.left, v.left + v.width - width),
      y: clamp(y, v.top, v.top + v.height - height),
    };
  }
  function setAnchor(x, y) {
    const size = rect(toggle);
    anchor = bounded(x, y, size.width, size.height);
  }
  function positionPanel(x, y) {
    panel.style.left = `${x}px`;
    panel.style.top = `${y}px`;
  }
  function renderPosition() {
    if (!anchor || !panel.classList.contains("weather-drag-positioned") || panel.classList.contains("is-collapsing")) return;
    syncViewportSize();
    const toggleRect = rect(toggle);
    if (isOpen()) {
      const panelRect = rect(panel);
      const target = bounded(anchor.x + openOffset.x, anchor.y + openOffset.y, panelRect.width, panelRect.height);
      positionPanel(target.x, target.y);
    } else {
      const target = bounded(anchor.x, anchor.y, toggleRect.width, toggleRect.height);
      anchor = target;
      positionPanel(target.x, target.y);
    }
  }
  function ensurePositioned() {
    if (panel.classList.contains("weather-drag-positioned")) return;
    const closedRect = rect(toggle);
    setAnchor(closedRect.left, closedRect.top);
    syncViewportSize();
    panel.classList.add("weather-drag-positioned");
    renderPosition();
  }
  function closeDrag() {
    if (!drag) return;
    const id = drag.pointerId;
    drag = null;
    panel.classList.remove("is-dragging");
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    if (toggle.hasPointerCapture?.(id)) {
      try { toggle.releasePointerCapture(id); } catch (_) { /* capture may already be lost */ }
    }
  }
  function beginActualDrag(event) {
    const opened = isOpen();
    const toggleRect = rect(toggle);
    const panelRect = rect(panel);
    if (!anchor) setAnchor(toggleRect.left, toggleRect.top);
    if (opened) {
      openOffset = { x: panelRect.left - toggleRect.left, y: panelRect.top - toggleRect.top };
      drag.grabX = drag.startX - panelRect.left;
      drag.grabY = drag.startY - panelRect.top;
      drag.width = panelRect.width;
      drag.height = panelRect.height;
    } else {
      openOffset = { x: 0, y: 0 };
      drag.grabX = drag.startX - toggleRect.left;
      drag.grabY = drag.startY - toggleRect.top;
      drag.width = toggleRect.width;
      drag.height = toggleRect.height;
    }
    drag.moved = true;
    panel.classList.add("is-dragging");
    ensurePositioned();
  }
  function onMove(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) <= threshold) return;
    if (!drag.moved) beginActualDrag(event);
    event.preventDefault();
    const desired = bounded(event.clientX - drag.grabX, event.clientY - drag.grabY, drag.width, drag.height);
    if (isOpen()) {
      // Expanded panel follows the pointer directly; recompute its offset from the rendered toggle origin.
      positionPanel(desired.x, desired.y);
      const toggleRect = rect(toggle);
      setAnchor(toggleRect.left, toggleRect.top);
      openOffset = { x: desired.x - anchor.x, y: desired.y - anchor.y };
    } else {
      anchor = desired;
      openOffset = { x: 0, y: 0 };
      positionPanel(desired.x, desired.y);
    }
  }
  function onUp(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    onMove(event);
    const didMove = drag.moved;
    closeDrag();
    if (didMove) suppressNextPointerClick = true;
  }
  function onCancel(event) {
    if (drag && (event.pointerId === undefined || event.pointerId === drag.pointerId)) {
      if (drag.moved) suppressNextPointerClick = true;
      closeDrag();
    }
  }
  toggle.addEventListener("pointerdown", (event) => {
    if (
      drag
      || event.isPrimary === false
      || (event.button !== undefined && event.button !== 0)
      || !root.classList.contains("scrolled")
      || root.classList.contains("scroll-controls-fallback")
    ) {
      return;
    }
    suppressNextPointerClick = false;
    drag = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, moved: false };
    try { toggle.setPointerCapture(event.pointerId); } catch (_) { /* window listeners are the fallback */ }
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  });
  toggle.addEventListener("lostpointercapture", onCancel);
  toggle.addEventListener("click", (event) => {
    if (event.detail === 0 || !suppressNextPointerClick) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    suppressNextPointerClick = false;
  }, true);
  function armCollapseCleanup() {
    clearTimeout(collapseTimer);
    const token = ++collapseToken;
    collapseTimer = setTimeout(() => finishCollapse(token, true), 500);
  }
  function targetReached() {
    if (!collapseTarget) return false;
    const current = rect(panel);
    return Math.abs(current.left - collapseTarget.x) <= 1
      && Math.abs(current.top - collapseTarget.y) <= 1
      && Math.abs(current.width - collapseTarget.width) <= 1
      && Math.abs(current.height - collapseTarget.height) <= 1;
  }
  function settleCollapse() {
    if (!collapseTarget) return;
    positionPanel(collapseTarget.x, collapseTarget.y);
    if (isOpen()) {
      panel.style.width = `${fullOpenSize.width}px`;
      panel.style.height = `${fullOpenSize.height}px`;
    }
  }
  function finishCollapse(token, settle = false) {
    if (token !== collapseToken || !panel.classList.contains("is-collapsing")) return;
    if (settle && !targetReached()) settleCollapse();
    clearTimeout(collapseTimer);
    collapseTimer = null;
    panel.classList.remove("is-collapsing");
    collapseTarget = null;
    fullOpenSize = null;
    panel.style.removeProperty("width");
    panel.style.removeProperty("height");
    panel.removeEventListener("transitionend", onCollapseTransition);
    panel.removeEventListener("transitioncancel", onCollapseTransition);
  }
  function onCollapseTransition(event) {
    if (event.type === "transitioncancel" || event.target !== panel || !["left", "top", "width", "height"].includes(event.propertyName)) return;
    if (targetReached()) finishCollapse(collapseToken);
  }
  function cancelCollapse() {
    ++collapseToken;
    clearTimeout(collapseTimer);
    collapseTimer = null;
    panel.classList.remove("is-collapsing");
    collapseTarget = null;
    fullOpenSize = null;
    panel.removeEventListener("transitionend", onCollapseTransition);
    panel.removeEventListener("transitioncancel", onCollapseTransition);
  }
  function closedTarget() {
    const v = view();
    const target = bounded(anchor?.x ?? rect(panel).left, anchor?.y ?? rect(panel).top, Math.min(56, v.width), Math.min(56, v.height));
    return { x: target.x, y: target.y, width: Math.min(56, v.width), height: Math.min(56, v.height) };
  }
  function openTarget() {
    const size = fullOpenSize || rect(panel);
    const target = bounded((anchor?.x ?? 0) + openOffset.x, (anchor?.y ?? 0) + openOffset.y, size.width, size.height);
    return { x: target.x, y: target.y, width: size.width, height: size.height };
  }
  panel.addEventListener("weather-panel:before-close", () => {
    clearReveal();
    if (panel.classList.contains("is-collapsing")) {
      collapseTarget = closedTarget();
      return;
    }
    if (!panel.classList.contains("weather-drag-positioned") || !root.classList.contains("scrolled") || root.classList.contains("scroll-controls-fallback") || reducedMotionQuery.matches) {
      cancelCollapse();
      return;
    }
    const openRect = rect(panel);
    fullOpenSize = { width: openRect.width, height: openRect.height };
    panel.classList.add("is-collapsing");
    rect(panel);
    collapseTarget = closedTarget();
  });
  panel.addEventListener("weather-panel:before-open", () => {
    if (!panel.classList.contains("is-collapsing")) ensurePositioned();
    closedBubbleRect = rect(toggle);
    openOffset = { x: 0, y: 0 };
  });
  panel.addEventListener("weather-panel:state-change", (event) => {
    if (event.detail?.open === false) {
      if (panel.classList.contains("is-collapsing")) {
        collapseTarget = closedTarget();
        positionPanel(collapseTarget.x, collapseTarget.y);
        armCollapseCleanup();
      } else if (panel.classList.contains("weather-drag-positioned") && root.classList.contains("scrolled") && !root.classList.contains("scroll-controls-fallback")) {
        renderPosition();
      }
      return;
    }
    if (panel.classList.contains("is-collapsing")) {
      collapseTarget = openTarget();
      positionPanel(collapseTarget.x, collapseTarget.y);
      clearReveal();
      armCollapseCleanup();
      return;
    }
    if (!closedBubbleRect || !panel.classList.contains("weather-drag-positioned")) return;
    renderPosition();
    const expanded = rect(panel);
    const top = Math.max(0, closedBubbleRect.top - expanded.top);
    const right = Math.max(0, expanded.right - closedBubbleRect.right);
    const bottom = Math.max(0, expanded.bottom - closedBubbleRect.bottom);
    const left = Math.max(0, closedBubbleRect.left - expanded.left);
    setRevealInsets({ top, right, bottom, left });
    panel.classList.add("is-revealing");
  });
  reducedMotionQuery.addEventListener?.("change", (event) => {
    if (!event.matches || !panel.classList.contains("is-collapsing")) return;
    finishCollapse(collapseToken, true);
  });
  function setRevealInsets(insets) {
    Object.entries(insets).forEach(([side, value]) => {
      const inset = Number.isFinite(value) ? value : 0;
      panel.style.setProperty(`--weather-reveal-${side}`, `${inset}px`);
    });
  }
  function clearReveal() {
    if (panel.classList.contains("is-revealing")) panel.classList.remove("is-revealing");
  }
  function onRevealAnimationEnd(event) {
    if (event.animationName === "weather-tile-reveal") clearReveal();
  }
  panel.addEventListener("animationend", onRevealAnimationEnd);
  panel.addEventListener("animationcancel", onRevealAnimationEnd);
  function viewportChanged() {
    if (panel.classList.contains("is-collapsing")) cancelCollapse();
    if (!anchor || root.classList.contains("scroll-controls-fallback")) return;
    if (!isOpen()) {
      const r = rect(toggle);
      anchor = bounded(anchor.x, anchor.y, r.width, r.height);
    } else {
      syncViewportSize();
      const r = rect(panel);
      const next = bounded(anchor.x + openOffset.x, anchor.y + openOffset.y, r.width, r.height);
      openOffset = { x: next.x - anchor.x, y: next.y - anchor.y };
    }
    renderPosition();
  }
  window.addEventListener("resize", viewportChanged);
  window.addEventListener("scroll", () => {
    if (!root.classList.contains("scrolled")) closeDrag();
  }, true);
  window.visualViewport?.addEventListener("resize", viewportChanged);
  window.visualViewport?.addEventListener("scroll", viewportChanged);
  new MutationObserver(() => {
    if (!root.classList.contains("scrolled") || root.classList.contains("scroll-controls-fallback")) {
      closeDrag();
      if (panel.classList.contains("is-collapsing")) cancelCollapse();
      return;
    }
    if (panel.classList.contains("weather-drag-positioned")) renderPosition();
  }).observe(root, { attributes: true, attributeFilter: ["class"] });
  new MutationObserver(() => {
    if (!isOpen()) clearReveal();
    if (panel.classList.contains("weather-drag-positioned")) renderPosition();
  }).observe(panel, { attributes: true, attributeFilter: ["class"] });
})();
