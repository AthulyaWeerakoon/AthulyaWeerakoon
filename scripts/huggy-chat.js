(function () {
  const API_BASE = (window.HUGGY_API_BASE || "https://huggy-worker.athulyaweerakoon.workers.dev/api/huggy").replace(/\/+$/, "");
  const STORAGE_KEY = "huggy.chat.v1";
  const DAILY_GRACE_MS = 60 * 1000;
  const WAKE_BACKOFF_MS = [2000, 4000, 8000, 15000, 30000, 60000];
  const MAX_WAKEUP_WAIT_MS = 12 * 60 * 1000;
  const MAX_VISIBLE_PAIRS = 40;
  const SPRITES = {
    asleep: "assets/images/huggy-asleep.png",
    thinking: "assets/images/huggy-thinking.png",
    waving: "assets/images/huggy-waving.png",
    sitting: "assets/images/huggy-sitting.png",
    standing: "assets/images/huggy-standing.png",
  };
  const spriteCache = preloadSprites(SPRITES);
  const LOCAL_QUOTA_REPLIES = [
    "You have been hanging with me for an awfully long time today. Huggy is out of daily budget and trying to look dignified about it.",
    "Tiny backend, finite allowance. Huggy is done answering for today, but he will sit here dramatically for a bit.",
    "Daily quota is gone. Huggy would love to answer, but the free-tier meter has filed a formal complaint.",
    "I am afraid today's Huggy budget has left the chat. Try again after the reset.",
  ];
  const STATUS_KINDS = {
    "Waking up...": "waking",
    "Hi there": "ready",
    Ready: "ready",
    "Thinking...": "ready",
    "Thinking deeply...": "ready",
    "Thinking deeper...": "ready",
    "Rate limited": "limited",
    "Daily limit": "daily",
    Asleep: "offline",
    "Offline-ish": "offline",
    "Network trouble": "offline",
  };

  const widget = document.getElementById("huggy-widget");
  const avatar = document.getElementById("huggy-avatar");
  const avatarImg = document.getElementById("huggy-avatar-img");
  const statusEl = document.getElementById("huggy-status");
  const chat = document.getElementById("huggy-chat");
  const closeButton = document.getElementById("huggy-chat-close");
  const messagesEl = document.getElementById("huggy-messages");
  const form = document.getElementById("huggy-form");
  const input = document.getElementById("huggy-input");
  const sendButton = form?.querySelector(".huggy-send");

  if (!widget || !avatar || !avatarImg || !statusEl || !chat || !closeButton || !messagesEl || !form || !input || !sendButton) {
    return;
  }

  const state = {
    visible: false,
    open: false,
    busy: false,
    disabled: false,
    dailyQuota: false,
    dailyGraceUntil: 0,
    messages: [],
    history: [],
    longTermContext: { summary: "" },
    compactPromise: null,
    lastQuotaReply: "",
    hasAskedQuestion: false,
  };

  restoreState();
  applySprite("asleep");
  renderMessages();
  setMode("asleep", "Waking up...");
  setDisabled(false);

  avatar.addEventListener("click", toggleChat);
  closeButton.addEventListener("click", closeChat);
  form.addEventListener("submit", handleSubmit);
  input.addEventListener("input", autosizeInput);
  input.addEventListener("keydown", handleInputKeydown);
  document.addEventListener("pointermove", handlePointerPriority, { passive: true });
  document.addEventListener("pointerdown", handlePointerPriority, { capture: true, passive: true });
  document.addEventListener("click", handlePriorityClick, true);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.open) {
      closeChat();
    }
  });

  wakeup();

  async function wakeup() {
    setMode("asleep", "Waking up...");
    setDisabled(true);
    const startedAt = Date.now();
    let attempt = 0;

    while (Date.now() - startedAt < MAX_WAKEUP_WAIT_MS) {
      try {
        const payload = await postJson("wakeup", {});

        if (isDailyQuotaPayload(payload)) {
          showWidget();
          enterSleepingQuota(payload.reply || quotaReply());
          return;
        }

        if (isWakeupPendingPayload(payload)) {
          const backoff = WAKE_BACKOFF_MS[Math.min(attempt, WAKE_BACKOFF_MS.length - 1)];
          const serverDelay = Number(payload.retry_after_seconds || payload?.metadata?.retry_after_seconds || 0) * 1000;
          const delay = Math.min(60000, Math.max(backoff, serverDelay));
          attempt += 1;
          await wait(delay);
          continue;
        }

        if (!payload.ready) {
          const error = new Error(payload.error || payload?.metadata?.error || "wakeup_failed");
          error.terminal = isTerminalWakeupFailure(payload);
          throw error;
        }

        const greeting = payload.reply || "Huggy is awake and ready to answer.";
        state.dailyQuota = false;
        state.dailyGraceUntil = 0;
        state.lastQuotaReply = "";
        ensureAssistantGreeting(greeting);
        setMode(
          state.hasAskedQuestion ? "standing" : "waving",
          state.hasAskedQuestion ? "Ready" : "Hi there",
        );
        setDisabled(false);
        saveState();
        showWidget();
        return;
      } catch (error) {
        if (error?.terminal) {
          break;
        }
        const backoff = WAKE_BACKOFF_MS[Math.min(attempt, WAKE_BACKOFF_MS.length - 1)];
        attempt += 1;
        if (Date.now() - startedAt + backoff < MAX_WAKEUP_WAIT_MS) {
          await wait(backoff);
          continue;
        }
        break;
      }
    }

    // Stay hidden when startup fails. Huggy should only appear once ready or
    // when the Worker explicitly reports that this visitor's daily quota is spent.
    setDisabled(true);
  }

  function isWakeupPendingPayload(payload) {
    return (
      payload?.http_status === 202 ||
      payload?.waking === true ||
      payload?.metadata?.error === "upstream_waking"
    );
  }

  function isTerminalWakeupFailure(payload) {
    const upstreamStatus = Number(payload?.status || payload?.metadata?.upstream_status || 0);
    const transientStatuses = [408, 425, 429, 502, 503, 504];
    return (
      (upstreamStatus >= 400 && !transientStatuses.includes(upstreamStatus)) ||
      (payload?.backend_refused === true && !isWakeupPendingPayload(payload)) ||
      payload?.metadata?.error === "missing_or_invalid_cloudflare_secret_header"
    );
  }

  function wait(delayMs) {
    return new Promise((resolve) => window.setTimeout(resolve, delayMs));
  }

  async function handleSubmit(event) {
    event.preventDefault();
    const message = input.value.trim();
    if (!message) {
      return;
    }

    if (state.disabled) {
      return;
    }

    state.hasAskedQuestion = true;

    if (state.dailyQuota) {
      appendMessage("user", message);
      input.value = "";
      autosizeInput();
      handleLocalDailyQuota();
      return;
    }

    appendMessage("user", message);
    input.value = "";
    autosizeInput();
    setBusy(true, state.compactPromise ? "Thinking deeply..." : "Thinking...");

    try {
      if (state.compactPromise) {
        await state.compactPromise;
      }

      const payload = await postJson("chat", {
        message,
        chat_history: state.history,
        long_term_context: state.longTermContext,
      });

      handleChatPayload(message, payload);
    } catch (error) {
      appendMessage("assistant", "Huggy tripped over the network cable. Try again in a moment.");
      setMode("sitting", "Network trouble");
    } finally {
      setBusy(false);
      saveState();
    }
  }

  function handleInputKeydown(event) {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) {
      return;
    }

    event.preventDefault();
    submitForm();
  }

  function handlePointerPriority(event) {
    if (!state.open || sendButton.disabled) {
      setPointerPriority("");
      return;
    }

    if (isPointInElement(event.clientX, event.clientY, sendButton)) {
      setPointerPriority("send");
      return;
    }

    if (isPointInElement(event.clientX, event.clientY, avatarImg) || isPointInElement(event.clientX, event.clientY, statusEl)) {
      setPointerPriority("avatar");
      return;
    }

    setPointerPriority("");
  }

  function handlePriorityClick(event) {
    if (!state.open || sendButton.disabled) {
      return;
    }

    if (!isPointInElement(event.clientX, event.clientY, sendButton)) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    setPointerPriority("send");
    submitForm();
  }

  function setPointerPriority(priority) {
    const sendPriority = priority === "send";
    const avatarPriority = priority === "avatar";
    widget.classList.toggle("send-priority", sendPriority);
    widget.classList.toggle("avatar-priority", avatarPriority);
    sendButton.classList.toggle("proxy-hover", sendPriority);
  }

  function isPointInElement(x, y, element) {
    const rect = element.getBoundingClientRect();
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  }

  function submitForm() {
    if (typeof form.requestSubmit === "function") {
      form.requestSubmit();
    } else {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    }
  }

  function handleChatPayload(userMessage, payload) {
    const reply = payload.reply || "Huggy did not receive a proper answer. Suspicious.";

    if (isDailyQuotaPayload(payload)) {
      appendMessage("assistant", reply);
      state.lastQuotaReply = reply;
      enterDailyQuotaGrace();
      return;
    }

    if (isRateLimitPayload(payload)) {
      appendMessage("assistant", reply);
      setMode("sitting", "Rate limited");
      return;
    }

    if (payload.backend_refused) {
      appendMessage("assistant", reply);
      setMode("standing", "Ready");
      return;
    }

    if (handleCommand(reply)) {
      addHistoryPair(userMessage, "I opened that for you.");
      setMode("standing", "Ready");
      return;
    }

    appendMessage("assistant", reply);
    addHistoryPair(userMessage, reply);
    setMode("standing", "Ready");
    scheduleCompaction();
  }

  function handleCommand(reply) {
    const command = reply.trim();
    if (command.startsWith("/navigate ")) {
      const section = command.slice("/navigate ".length).trim().replace(/^#/, "");
      const target = document.getElementById(section);
      if (target) {
        target.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce), (max-width: 768px)").matches ? "instant" : "smooth", block: "start" });
        appendMessage("assistant", `Taking you to ${section}.`);
        return true;
      }
    }

    if (command.startsWith("/open ") || command.startsWith("/open-link ")) {
      const href = command.replace(/^\/open(?:-link)?\s+/, "").trim();
      try {
        const url = new URL(href, window.location.href);
        window.open(url.href, "_blank", "noopener,noreferrer");
        appendMessage("assistant", "Opening that in a new tab.");
        return true;
      } catch {
        return false;
      }
    }

    return false;
  }

  function scheduleCompaction() {
    if (state.compactPromise || state.history.length < 8) {
      return;
    }

    const compactInput = state.history.slice();
    const previousContext = state.longTermContext;
    state.compactPromise = postJson("compact-context", {
      chat_history: compactInput,
      previous_long_term_context: previousContext,
    })
      .then((payload) => {
        if (!payload.backend_refused && payload.long_term_context) {
          state.longTermContext = payload.long_term_context;
          state.history = [];
        }
      })
      .catch(() => {
        // Compaction is opportunistic; keep the regular history if it fails.
      })
      .finally(() => {
        state.compactPromise = null;
        saveState();
      });
  }

  async function postJson(endpoint, body) {
    const response = await fetch(`${API_BASE}/${endpoint}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    let payload = {};
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = { error: "invalid_backend_response", body: text };
      }
    }
    payload.http_status = response.status;
    const retryAfter = Number.parseInt(response.headers.get("retry-after"), 10);
    if (Number.isFinite(retryAfter) && retryAfter > 0) {
      payload.retry_after_seconds = retryAfter;
    }
    return payload;
  }

  function addHistoryPair(user, assistant) {
    state.history.push({ user, assistant });
    if (state.history.length > MAX_VISIBLE_PAIRS) {
      state.history = state.history.slice(-MAX_VISIBLE_PAIRS);
    }
  }

  function appendMessage(role, text) {
    state.messages.push({ role, text, at: Date.now() });
    if (state.messages.length > MAX_VISIBLE_PAIRS * 2) {
      state.messages = state.messages.slice(-MAX_VISIBLE_PAIRS * 2);
    }
    renderMessages();
    saveState();
  }

  function ensureAssistantGreeting(text) {
    if (state.messages.length === 0) {
      appendMessage("assistant", text);
    }
  }

  function renderMessages() {
    messagesEl.innerHTML = "";
    for (const message of state.messages) {
      const bubble = document.createElement("div");
      bubble.className = `huggy-message ${message.role === "user" ? "user" : "assistant"}`;
      if (message.role === "assistant") {
        bubble.innerHTML = formatAssistantMessage(message.text);
      } else {
        bubble.textContent = message.text;
      }
      messagesEl.appendChild(bubble);
    }
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function toggleChat() {
    state.open ? closeChat() : openChat();
  }

  function openChat() {
    if (!document.documentElement.classList.contains("scrolled")) return;
    state.open = true;
    chat.inert = false;
    chat.setAttribute("aria-hidden", "false");
    widget.classList.add("chat-open");
    avatar.setAttribute("aria-expanded", "true");
    avatar.setAttribute("aria-label", "Close Huggy chat");
    window.setTimeout(() => {
      if (state.open && document.documentElement.classList.contains("scrolled")) input.focus({ preventScroll: true });
    }, 80);
  }

  function closeChat({ restoreFocus = true } = {}) {
    const focusWasInChat = chat.contains(document.activeElement);
    state.open = false;
    chat.inert = true;
    chat.setAttribute("aria-hidden", "true");
    widget.classList.remove("chat-open");
    avatar.setAttribute("aria-expanded", "false");
    avatar.setAttribute("aria-label", "Open Huggy chat");
    if (restoreFocus && focusWasInChat && !avatar.hidden && widget.classList.contains("huggy-visible")) avatar.focus({ preventScroll: true });
  }

  function showWidget() {
    state.visible = true;
    widget.hidden = false;
    widget.setAttribute("aria-hidden", "true");
    avatar.inert = true;
    if (document.documentElement.classList.contains("scrolled")) revealWidget();
  }

  function revealWidget() {
    if (!state.visible) return;
    widget.setAttribute("aria-hidden", "false");
    avatar.inert = false;
    requestAnimationFrame(() => widget.classList.add("huggy-visible"));
  }

  function hideWidget() {
    if (!state.visible) return;
    if (state.open) closeChat({ restoreFocus: false });
    if (widget.contains(document.activeElement)) {
      const brand = document.querySelector(".brand");
      brand?.focus({ preventScroll: true });
    }
    widget.classList.remove("huggy-visible");
    widget.setAttribute("aria-hidden", "true");
    avatar.inert = true;
  }

  const scrollStateObserver = new MutationObserver(() => {
    if (document.documentElement.classList.contains("scrolled")) revealWidget();
    else hideWidget();
  });
  scrollStateObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

  function setMode(mode, status) {
    applySprite(mode);
    widget.dataset.huggyState = mode;
    statusEl.dataset.huggyStatus = STATUS_KINDS[status] || "ready";
    statusEl.setAttribute("aria-label", status);
    statusEl.title = status;
    statusEl.textContent = "";
  }

  function preloadSprites(sprites) {
    return Object.fromEntries(
      Object.entries(sprites).map(([mode, src]) => {
        const image = new Image();
        image.decoding = "async";
        image.src = src;
        return [mode, image];
      }),
    );
  }

  function applySprite(mode) {
    const image = spriteCache[mode] || spriteCache.standing;
    if (!image || avatarImg.src.endsWith(image.getAttribute("src"))) {
      return;
    }
    avatarImg.src = image.currentSrc || image.src;
  }

  function setBusy(isBusy, status = "Thinking...") {
    state.busy = isBusy;
    input.disabled = isBusy || state.disabled;
    sendButton.disabled = isBusy || state.disabled;
    if (isBusy) {
      setMode("thinking", status);
    } else if (!state.disabled && !state.dailyQuota) {
      setMode(state.hasAskedQuestion ? "standing" : "waving", state.hasAskedQuestion ? "Ready" : "Hi there");
    }
  }

  function setDisabled(disabled) {
    state.disabled = disabled;
    input.disabled = disabled || state.busy;
    sendButton.disabled = disabled || state.busy;
    input.placeholder = disabled ? "Huggy is asleep for now." : "Ask Huggy about Athulya...";
  }

  function enterDailyQuotaGrace() {
    state.dailyQuota = true;
    state.dailyGraceUntil = Date.now() + DAILY_GRACE_MS;
    setMode("sitting", "Daily limit");
    setDisabled(false);

    window.setTimeout(() => {
      if (state.dailyQuota && Date.now() >= state.dailyGraceUntil) {
        setMode("asleep", "Asleep");
        setDisabled(true);
        saveState();
      }
    }, DAILY_GRACE_MS);
  }

  function enterSleepingQuota(reply) {
    state.dailyQuota = true;
    state.dailyGraceUntil = 0;
    state.lastQuotaReply = reply;
    ensureAssistantGreeting(reply);
    setMode("asleep", "Asleep");
    setDisabled(true);
    saveState();
  }

  function handleLocalDailyQuota() {
    if (Date.now() < state.dailyGraceUntil) {
      appendMessage("assistant", state.lastQuotaReply || quotaReply());
      setMode("sitting", "Daily limit");
      return;
    }
    appendMessage("assistant", "Huggy is asleep now. The daily quota is done, and he is taking the boundary-setting very seriously.");
    setMode("asleep", "Asleep");
    setDisabled(true);
  }

  function isDailyQuotaPayload(payload) {
    const error = payload?.metadata?.error || payload?.metadata?.rate_limit?.error;
    return payload?.http_status === 429 && (
      error === "worker_daily_rate_limited" ||
      error === "daily_ip_request_limit_reached" ||
      error === "daily_ip_payload_word_limit_reached" ||
      error === "daily_ip_weighted_word_limit_reached"
    );
  }

  function isRateLimitPayload(payload) {
    return payload?.metadata?.rate_limit?.error === "rate_limited";
  }

  function quotaReply() {
    return LOCAL_QUOTA_REPLIES[Math.floor(Math.random() * LOCAL_QUOTA_REPLIES.length)];
  }

  function autosizeInput() {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 128)}px`;
  }

  function saveState() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          messages: state.messages,
          history: state.history,
          longTermContext: state.longTermContext,
          dailyQuota: state.dailyQuota,
          dailyGraceUntil: state.dailyGraceUntil,
          lastQuotaReply: state.lastQuotaReply,
          hasAskedQuestion: state.hasAskedQuestion,
        }),
      );
    } catch {
      // Storage is a comfort feature, not a hard requirement.
    }
  }

  function restoreState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        return;
      }
      const saved = JSON.parse(raw);
      state.messages = Array.isArray(saved.messages) ? saved.messages : [];
      state.history = Array.isArray(saved.history) ? saved.history : [];
      state.longTermContext = saved.longTermContext || { summary: "" };
      state.dailyQuota = Boolean(saved.dailyQuota);
      state.dailyGraceUntil = Number(saved.dailyGraceUntil || 0);
      state.lastQuotaReply = saved.lastQuotaReply || "";
      state.hasAskedQuestion = Boolean(saved.hasAskedQuestion || state.history.length || state.messages.some((message) => message.role === "user"));
    } catch {
      localStorage.removeItem(STORAGE_KEY);
    }
  }

  function formatAssistantMessage(text) {
    const lines = normalizeAssistantText(text).split(/\r?\n/);
    const parts = [];
    let listItems = [];

    function flushList() {
      if (!listItems.length) {
        return;
      }
      parts.push(`<ul>${listItems.map((item) => `<li>${formatInlineMarkdown(item)}</li>`).join("")}</ul>`);
      listItems = [];
    }

    for (const line of lines) {
      const match = line.match(/^\s*[-*]\s+(.+)$/);
      if (match) {
        listItems.push(match[1]);
        continue;
      }

      flushList();
      if (line.trim()) {
        parts.push(`<p>${formatInlineMarkdown(line.trim())}</p>`);
      }
    }

    flushList();
    return parts.join("");
  }

  function normalizeAssistantText(value) {
    return String(value)
      .replace(/\\([*_`])/g, "$1")
      .replace(/&#x20;|&nbsp;/gi, " ")
      .replace(/[\u00a0\u202f]/g, " ");
  }

  function formatInlineMarkdown(value) {
    return escapeHtml(value).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }
})();
