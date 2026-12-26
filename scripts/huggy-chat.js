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
  const catalogueUrl = new URL("knowledge/huggy-link-catalogue.json", document.baseURI);
  const cataloguePromise = catalogueUrl.origin === window.location.origin
    ? fetch(catalogueUrl, { credentials: "same-origin" })
    .then((response) => { if (!response.ok) throw new Error("catalogue unavailable"); return response.json(); })
    .then((value) => validateCatalogue(value))
    .catch(() => null)
    : Promise.resolve(null);
  let linkCatalogue = null;

  function validateCatalogue(value) {
    const sections = ["about", "articles", "projects", "experience", "skills", "education"];
    if (!value || Object.keys(value).sort().join(",") !== "links,sections,version" || value.version !== 1 || JSON.stringify(value.sections) !== JSON.stringify(sections) || !Array.isArray(value.links) || value.links.length !== 16) throw new Error("invalid catalogue");
    const ids = new Set(), urls = new Set(), aliases = new Set();
    for (const item of value.links) {
      if (!item || Object.keys(item).sort().join(",") !== "aliases,id,label,url" || typeof item.id !== "string" || typeof item.label !== "string" || !Array.isArray(item.aliases) || typeof item.url !== "string") throw new Error("invalid entry");
      const url = new URL(item.url);
      if (url.protocol !== "https:" || url.href !== item.url || url.username || url.password || url.search || url.hash || ids.has(item.id) || urls.has(item.url)) throw new Error("unsafe entry");
      ids.add(item.id); urls.add(item.url);
      for (const alias of item.aliases) {
        if (typeof alias !== "string") throw new Error("invalid alias");
        const key = normalizeIntent(alias);
        if (!key || aliases.has(key)) throw new Error("duplicate alias");
        aliases.add(key);
      }
    }
    return value;
  }

  function normalizeIntent(value) { return String(value).toLowerCase().replace(/[^a-z0-9\s:/._-]+/g, " ").replace(/\s+/g, " ").trim(); }
  function classifyIntent(value) {
    if (/\b(?:what|which|where|how|explain|describe|tell me)\b/i.test(value) || (/\b(?:don['’]t|do not|never|no need to)\b/i.test(value) && /\b(?:open|visit|take me to|jump to|scroll to|navigate to|go to)\b/i.test(value))) return "info";
    return /\b(?:open|visit|take me to|jump to|scroll to|navigate to|go to)\b/i.test(value) ? "go" : "info";
  }
  function findCommand(value, catalogue) {
    const tokens = value.match(/https?:\/\/[^\s]+/g) || [];
    if (tokens.some((token) => !catalogue.links.some((item) => item.url === token)) || new Set(tokens).size > 1) return null;
    const cleaned = tokens.reduce((text, token) => text.replace(token, " "), value);
    const text = normalizeIntent(cleaned);
    if (text.split(/\s+/).length + tokens.length > 18) return null;
    const padded = ` ${text} `;
    const sectionAliases = {
      about: ["about", "intro", "introduction", "profile"],
      articles: ["articles", "article", "blog", "blogs", "writing", "writings"],
      projects: ["projects", "project", "portfolio work"],
      experience: ["experience", "experiences", "work experience", "career", "jobs", "internship"],
      skills: ["skills", "skill", "tech stack", "technologies", "tools"],
      education: ["education", "educational", "degree", "university", "studies"],
    };
    const sectionAsked = /\b(?:show me|can i see|open|visit|take me to|jump to|scroll to|navigate to|go to)\b/.test(text);
    const articleIntent = /\b(?:article|blog post)\b/i.test(value);
    const nav = sectionAsked && !articleIntent ? catalogue.sections.filter((section) => (sectionAliases[section] || [section]).some((alias) => padded.includes(` ${normalizeIntent(alias)} `))) : [];
    const mixed = /\b(?:what|which|where|how|explain|describe|tell me)\b/i.test(value);
    const infoPhrase = /\bshow me his projects\b/i.test(value);
    const external = catalogue.links.filter((item) => item.aliases.some((alias) => padded.includes(` ${normalizeIntent(alias)} `)) || tokens.includes(item.url));
    if (/\b(?:don['’]t|do not|never|no need to)\b/i.test(value) && /\b(?:open|visit|take me to|jump to|scroll to|navigate to|go to)\b/i.test(value)) return null;
    if (nav.length && external.length) return null;
    if (nav.length === 1 && !mixed && !infoPhrase && !/\b(?:and|also)\b/.test(text)) return `/navigate ${nav[0]}`;
    if (classifyIntent(value) !== "go") return null;
    if (articleIntent) {
      const articles = external.filter((item) => item.id.startsWith("article-"));
      const namedArticles = catalogue.links.filter((item) => item.id.startsWith("article-") && item.aliases.some((alias) => padded.includes(` ${normalizeIntent(alias)} `)));
      if (namedArticles.length === 1) {
        const otherTargets = external.filter((item) => item.id !== namedArticles[0].id);
        const mediumSeparated = otherTargets.length === 1 && otherTargets[0].id === "medium" && /\bmedium\b.*\b(?:and|also)\b/.test(text);
        if ((otherTargets.length && (otherTargets.length !== 1 || otherTargets[0].id !== "medium")) || mediumSeparated) return null;
        return `/open-link ${namedArticles[0].url}`;
      }
      return articles.length === 1 && external.length === 1 ? `/open-link ${articles[0].url}` : null;
    }
    return external.length === 1 ? `/open-link ${external[0].url}` : null;
  }
  function resolveSavedLink(linkId, catalogue) {
    return catalogue?.links.find((item) => item.id === linkId) || null;
  }
  function authorizeCommand(userMessage, reply, catalogue) {
    const command = validateCommand(reply, catalogue);
    return command && findCommand(userMessage, catalogue) === command ? command : null;
  }
  function safeDisplayReply(reply, authorizedCommand) {
    return !authorizedCommand && /^\s*\/(?:navigate|open-link|open)\b/i.test(reply)
      ? "I can only navigate to verified portfolio sections and catalogue links. Ask me about a destination, and I’ll help without guessing."
      : reply;
  }
  function makeLinkMessage(role, prefix, linkId, at = Date.now()) {
    return { role, text: prefix, linkId, at };
  }
  function serializeChatState(current) {
    return JSON.stringify({
      messages: current.messages,
      history: current.history,
      longTermContext: current.longTermContext,
      dailyQuota: current.dailyQuota,
      dailyGraceUntil: current.dailyGraceUntil,
      lastQuotaReply: current.lastQuotaReply,
      hasAskedQuestion: current.hasAskedQuestion,
    });
  }
  function shouldAppendGreeting(messages) { return messages.length === 0; }
  function canOpenChat(widgetReady, pageScrolled) { return widgetReady && pageScrolled; }
  function attemptCatalogueOpen(item) {
    try { window.open(item.url, "_blank", "noopener,noreferrer"); } catch { /* retain clickable fallback */ }
    return { linkId: item.id, label: item.label, url: item.url };
  }
  window.HuggyCommandHelpers = { validateCatalogue, classifyIntent, findCommand, validateCommand, formatInlineMarkdown, formatAssistantMessage, attemptCatalogueOpen, resolveSavedLink, authorizeCommand, safeDisplayReply, makeLinkMessage, serializeChatState, shouldAppendGreeting, canOpenChat };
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
  cataloguePromise.then((catalogue) => { linkCatalogue = catalogue; renderMessages(); });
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
          const delay = pendingWakeDelay(attempt, payload);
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

  function pendingWakeDelay(attempt, payload) {
    const backoff = WAKE_BACKOFF_MS[Math.min(attempt, WAKE_BACKOFF_MS.length - 1)];
    const serverDelay = Number(payload.retry_after_seconds || payload?.metadata?.retry_after_seconds || 0) * 1000;
    return Math.min(60000, Math.max(backoff, serverDelay));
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

      linkCatalogue = await cataloguePromise;
      await handleChatPayload(message, payload);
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

  async function handleChatPayload(userMessage, payload) {
    let reply = payload.reply || "Huggy did not receive a proper answer. Suspicious.";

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

    const command = linkCatalogue ? authorizeCommand(userMessage, reply, linkCatalogue) : null;
    reply = safeDisplayReply(reply, command);
    if (command) {
      const result = await handleCommand(command, linkCatalogue);
      if (result) {
        addHistoryPair(userMessage, result.historyText);
        setMode("standing", "Ready");
        return;
      }
      reply = safeDisplayReply(reply, null);
    }

    appendMessage("assistant", reply);
    addHistoryPair(userMessage, reply);
    setMode("standing", "Ready");
    scheduleCompaction();
  }

  function validateCommand(command, catalogue) {
    if (typeof command !== "string" || command !== command.trim()) return null;
    const nav = command.match(/^\/navigate (about|articles|projects|experience|skills|education)$/);
    if (nav && catalogue.sections.includes(nav[1])) return command;
    const link = command.match(/^\/open-link (https:\/\/\S+)$/);
    return link && catalogue.links.some((item) => item.url === link[1]) ? command : null;
  }

  async function handleCommand(command, catalogue) {
    const nav = command.match(/^\/navigate (.+)$/);
    if (nav) {
      const target = document.getElementById(nav[1]);
      if (!target || !catalogue.sections.includes(nav[1])) return null;
      target.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce), (max-width: 768px)").matches ? "instant" : "smooth", block: "start" });
      appendMessage("assistant", `Taking you to ${nav[1]}.`);
      return { historyText: `Navigated to the ${nav[1]} section.` };
    }
    const link = catalogue.links.find((item) => command === `/open-link ${item.url}`);
    if (!link) return null;
    const safeLink = attemptCatalogueOpen(link);
    const prefixes = ["Here you go:", "This way:", "A little shortcut:"];
    appendLinkMessage("assistant", prefixes[Math.floor(Math.random() * prefixes.length)], safeLink.linkId);
    return { historyText: `Shared the ${link.label} link.` };
  }

  function appendLinkMessage(role, prefix, linkId) {
    state.messages.push(makeLinkMessage(role, prefix, linkId));
    if (state.messages.length > MAX_VISIBLE_PAIRS * 2) state.messages = state.messages.slice(-MAX_VISIBLE_PAIRS * 2);
    renderMessages(); saveState();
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
    if (shouldAppendGreeting(state.messages)) {
      appendMessage("assistant", text);
    }
  }

  function renderMessages() {
    messagesEl.innerHTML = "";
    for (const message of state.messages) {
      const bubble = document.createElement("div");
      bubble.className = `huggy-message ${message.role === "user" ? "user" : "assistant"}`;
      if (message.role === "assistant") {
        const savedLink = message.linkId && resolveSavedLink(message.linkId, linkCatalogue);
        if (message.linkId) {
          if (savedLink) {
            const prefix = document.createTextNode(`${message.text} `);
            const anchor = document.createElement("a");
            anchor.textContent = savedLink.label;
            anchor.href = savedLink.url;
            anchor.target = "_blank";
            anchor.rel = "noopener noreferrer";
            bubble.append(prefix, anchor);
          } else bubble.textContent = message.text;
        } else bubble.innerHTML = formatAssistantMessage(message.text, linkCatalogue);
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
    if (!canOpenChat(state.visible, document.documentElement.classList.contains("scrolled"))) return;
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
        serializeChatState(state),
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

  function formatAssistantMessage(text, catalogue) {
    const lines = normalizeAssistantText(text).split(/\r?\n/);
    const parts = [];
    let listItems = [];
    function flushList() {
      if (listItems.length) parts.push(`<ul>${listItems.map((item) => `<li>${formatInlineMarkdown(item, catalogue)}</li>`).join("")}</ul>`);
      listItems = [];
    }
    for (const line of lines) {
      const match = line.match(/^\s*[-*]\s+(.+)$/);
      if (match) { listItems.push(match[1]); continue; }
      flushList();
      if (line.trim()) parts.push(`<p>${formatInlineMarkdown(line.trim(), catalogue)}</p>`);
    }
    flushList();
    return parts.join("");
  }

  function normalizeAssistantText(value) {
    return String(value).replace(/\\([*_`])/g, "$1").replace(/[\u00a0\u202f]/g, " ");
  }

  function formatInlineMarkdown(value, catalogue) {
    const input = String(value);
    const linkSyntax = input.match(/\[[^\]]*\]\(/g) || [];
    if (linkSyntax.length) {
      let bracketDepth = 0;
      for (const character of input) {
        if (character === "[") {
          bracketDepth += 1;
          if (bracketDepth > 1) return escapeHtml(input);
        } else if (character === "]") {
          bracketDepth -= 1;
          if (bracketDepth < 0) return escapeHtml(input);
        }
      }
      if (bracketDepth !== 0 || /\\\[[^\]]*\]\(/.test(input)) return escapeHtml(input);
      const pattern = /\[([^\[\]&<>]+)\]\((https:\/\/[^\s()]+)\)/g;
      const tokens = [];
      let match;
      while ((match = pattern.exec(input)) !== null) {
        if (input[pattern.lastIndex] === ")") return escapeHtml(input);
        const item = catalogue?.links.find((entry) => entry.url === match[2]);
        if (!item) return escapeHtml(input);
        tokens.push({ index: match.index, end: pattern.lastIndex, label: match[1], item });
      }
      if (tokens.length !== linkSyntax.length) return escapeHtml(input);
      let output = "";
      let cursor = 0;
      for (const token of tokens) {
        output += formatInlineMarkdown(input.slice(cursor, token.index), null);
        output += `<a href="${escapeHtml(token.item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(token.label)}</a>`;
        cursor = token.end;
      }
      return output + formatInlineMarkdown(input.slice(cursor), null);
    }
    let output = escapeHtml(input);
    output = output.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    output = output.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, "$1<em>$2</em>");
    return output;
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
