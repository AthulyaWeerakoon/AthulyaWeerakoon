import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";

const env = {
  HUGGY_SPACE_URL: "https://atleebugs-huggy.hf.space/",
  HUGGY_SPACE_REPO_ID: "AtleeBugs/Huggy",
  HUGGY_CLOUDFLARE_SECRET: "test-secret",
  HUGGY_DAILY_REQUEST_LIMIT: "100",
  HUGGY_DEV_MEMORY_QUOTA: "true",
  HUGGY_OUTPUT_PROVIDER: "groq",
  HUGGY_PUBLIC_ROOT_TIMEOUT_MS: "30",
  HUGGY_HUB_TIMEOUT_MS: "30",
};

async function wake(responses, overrides = {}, ip = "192.0.2.9") {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const next = responses.shift();
    return typeof next === "function" ? next(url, init) : next;
  };
  try {
    const request = new Request("https://worker.example/api/huggy/wakeup", {
      method: "POST",
      headers: { "cf-connecting-ip": ip },
      body: "{}",
    });
    const response = await worker.fetch(request, { ...env, ...overrides });
    return { response, payload: await response.json(), calls };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function chat(body = { message: "hello" }, overrides = {}, ip = "192.0.2.31", upstreamPayload = {}) {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json({ data: [upstreamPayload] });
  };
  try {
    const request = new Request("https://worker.example/api/huggy/chat", {
      method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify(body),
    });
    const response = await worker.fetch(request, { ...env, ...overrides });
    return { response, payload: await response.json(), calls };
  } finally { globalThis.fetch = originalFetch; }
}

const root = (status = 200, body = "ok") => new Response(body, { status });
const hub = (stage) => Response.json({ runtime: { stage } });

test("ready requires root 2xx and RUNNING Hub; checks are credential-free GETs", async () => {
  const result = await wake([root(), hub("RUNNING")]);
  assert.equal(result.response.status, 200);
  assert.equal(result.payload.ready, true);
  assert.equal(result.payload.metadata.runtime_stage, "RUNNING");
  assert.equal(result.response.headers.get("retry-after"), null);
  assert.deepEqual(result.calls.map((call) => call.url), [
    "https://atleebugs-huggy.hf.space/",
    "https://huggingface.co/api/spaces/AtleeBugs/Huggy?expand[]=runtime",
  ]);
  for (const call of result.calls) {
    assert.equal(call.init.method, "GET");
    assert.equal(call.init.redirect, "manual");
    assert.equal(JSON.stringify(call.init).includes("test-secret"), false);
  }
});

test("large unused root body does not block RUNNING readiness", async () => {
  const result = await wake([root(200, "x".repeat(70_000)), hub("RUNNING")]);
  assert.equal(result.response.status, 200);
});

test("runtime stage mapping", async () => {
  const cases = [
    ["APP_STARTING", 202, "waking", true],
    ["BUILDING", 202, "waking", true],
    ["RUNNING_BUILDING", 202, "waking", true],
    ["SLEEPING", 202, "wake-requested", true],
    ["STOPPED", 202, "wake-requested", true],
    ["PAUSED", 502, null, false],
    ["BUILD_ERROR", 502, null, false],
    ["odd", 202, "unknown", true],
  ];
  for (const [stage, status, state, waking] of cases) {
    const result = await wake([root(), hub(stage)]);
    assert.equal(result.response.status, status, stage);
    assert.equal(result.payload.waking, waking, stage);
    assert.equal(result.payload.metadata.runtime_stage, stage);
    assert.equal(result.response.headers.get("x-huggy-wakeup-state"), state, stage);
    assert.equal(result.response.headers.has("retry-after"), status === 202);
  }
});

test("wake copy is warm and state-accurate without changing readiness or metadata", async () => {
  const originalRandom = Math.random;
  try {
    for (const [random, stage, expectedState, expectedText] of [
      [0, "APP_STARTING", "waking", /confirmed startup/i],
      [0.99, "APP_STARTING", "waking", /startup is underway/i],
      [0, "SLEEPING", "wake-requested", /hasn't confirmed startup/i],
      [0.99, "SLEEPING", "wake-requested", /hasn't confirmed it is starting/i],
      [0, "ODD", "unknown", /can't confirm.*starting/i],
      [0.99, "ODD", "unknown", /hasn't confirmed its status/i],
      [0, "PAUSED", null, /unavailable.*needs attention/i],
      [0.99, "RUNTIME_ERROR", null, /unavailable at the moment/i],
    ]) {
      Math.random = () => random;
      const result = await wake([root(), hub(stage)]);
      assert.match(result.payload.reply, expectedText);
      assert.equal(result.payload.ready, false);
      assert.equal(result.response.headers.get("x-huggy-wakeup-state"), expectedState);
      assert.equal(result.payload.metadata.runtime_stage, stage);
      const terminal = ["PAUSED", "RUNTIME_ERROR"].includes(stage);
      assert.equal(result.response.status, terminal ? 502 : 202);
      assert.equal(result.payload.waking, !terminal);
      assert.equal(result.payload.error, terminal ? "wakeup_failed" : undefined);
      assert.equal(result.payload.metadata.error, terminal ? "wakeup_failed" : "upstream_waking");
      assert.equal(result.payload.metadata.reason, terminal ? "runtime_terminal" : stage === "APP_STARTING" ? "startup_in_progress" : stage === "SLEEPING" ? "wake_requested_unconfirmed" : "runtime_stage_unknown");
      assert.equal(result.payload.metadata.wakeup_state, terminal ? "terminal" : stage === "APP_STARTING" ? "pending" : stage === "SLEEPING" ? "pending" : "unknown");
      assert.equal(result.response.headers.has("retry-after"), !terminal);
      assert.equal(result.payload.metadata.retry_after_seconds, terminal ? undefined : 3);
    }
    Math.random = () => 0;
    const ready = await wake([root(), hub("RUNNING")]);
    assert.match(ready.payload.reply, /ready/i);
    assert.equal(ready.payload.ready, true);
    assert.equal(ready.payload.waking, undefined);
    assert.equal(ready.response.status, 200);
  } finally { Math.random = originalRandom; }
});

test("missing, malformed, and unrecognized runtime status remains unknown", async () => {
  for (const response of [Response.json({}), new Response("not-json"), hub("UNKNOWN")]) {
    const result = await wake([root(), response]);
    assert.equal(result.response.status, 202);
    assert.equal(result.response.headers.get("x-huggy-wakeup-state"), "unknown");
  }
});

test("root transient failure still checks Hub, including confirmed startup", async () => {
  const running = await wake([root(503), hub("RUNNING")]);
  assert.equal(running.calls.length, 2);
  assert.equal(running.response.status, 202);
  const starting = await wake([root(503), hub("APP_STARTING")]);
  assert.equal(starting.response.status, 202);
  assert.equal(starting.response.headers.get("x-huggy-wakeup-state"), "waking");
});

test("root timeout still checks Hub", async () => {
  const timeoutRoot = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => {
      const error = new Error("aborted");
      error.name = "AbortError";
      reject(error);
    }, { once: true });
  });
  const result = await wake([timeoutRoot, hub("APP_STARTING")], { HUGGY_PUBLIC_ROOT_TIMEOUT_MS: "5" });
  assert.equal(result.calls.length, 2);
  assert.equal(result.response.status, 202);
  assert.equal(result.response.headers.get("x-huggy-wakeup-state"), "waking");
});

test("terminal root rejection wins over transient or timed-out Hub checks", async () => {
  for (const status of [302, 404]) {
    const transient = await wake([root(status), root(503)]);
    assert.equal(transient.response.status, 502);
    assert.equal(transient.payload.metadata.reason, "public_root_rejected");
    const timeout = (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(Object.assign(new Error(), { name: "AbortError" })), { once: true });
    });
    const timed = await wake([root(status), timeout], { HUGGY_HUB_TIMEOUT_MS: "5" });
    assert.equal(timed.response.status, 502);
    assert.equal(timed.payload.metadata.reason, "public_root_rejected");
  }
});

test("invalid configuration and quota denial make no outbound requests", async () => {
  const invalid = await wake([], { HUGGY_SPACE_URL: "http://bad/" });
  assert.equal(invalid.response.status, 502);
  assert.equal(invalid.calls.length, 0);
  const unavailable = await wake([], { HUGGY_DEV_MEMORY_QUOTA: "false", HUGGY_RATE_LIMIT_KV: undefined });
  assert.equal(unavailable.response.status, 503);
  assert.equal(unavailable.payload.metadata.error, "quota_storage_unavailable");
  assert.equal(unavailable.calls.length, 0);
});

test("daily quota replies vary while retaining the Worker-specific 429 marker", async () => {
  const originalRandom = Math.random;
  try {
    const replies = [];
    for (const [index, random] of [0, 0.99].entries()) {
      const ip = `198.51.100.${index + 20}`;
      await chat({ message: "hello" }, { HUGGY_DAILY_REQUEST_LIMIT: "1" }, ip,
        { reply: "ok", backend_refused: false, metadata: { provider: "groq", completion_token_cap: 240, completion_tokens: 0 } });
      Math.random = () => random;
      const result = await chat({ message: "again" }, { HUGGY_DAILY_REQUEST_LIMIT: "1" }, ip);
      assert.equal(result.response.status, 429);
      assert.equal(result.payload.metadata.error, "worker_daily_rate_limited");
      assert.equal(result.payload.backend_refused, true);
      assert.match(result.payload.reply, /Huggy|backend|quota|allowance/i);
      assert.equal(result.calls.length, 0);
      replies.push(result.payload.reply);
    }
    assert.notEqual(replies[0], replies[1]);
  } finally { Math.random = originalRandom; }
});

test("Hub response is capped and body timeout is reported as hub_timeout", async () => {
  const oversized = await wake([root(), new Response(new Uint8Array(65_537))]);
  assert.equal(oversized.response.status, 202);
  const stalled = () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array([123])); },
  }));
  const before = Date.now();
  const timed = await wake([root(), stalled()], { HUGGY_HUB_TIMEOUT_MS: "10" });
  assert.equal(timed.response.status, 202);
  assert.equal(timed.payload.metadata.reason, "hub_timeout");
  assert.ok(Date.now() - before < 500);
});

test("chat retains authenticated Gradio POST and SSE GET behavior", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return calls.length === 1 ? Response.json({ event_id: "e" }) : new Response('data: [{"reply":"ok"}]\n');
  };
  try {
    await worker.fetch(new Request("https://worker.example/api/huggy/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "hello" }),
    }), env);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.match(calls[0].url, /gradio_api\/call\/chat_v2$/);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["x-huggy-secret"], "test-secret");
  assert.match(calls[1].url, /gradio_api\/call\/chat_v2\/e$/);
  assert.equal(calls[1].init.method, "GET");
});

test("chat v2 ignores browser quota knobs and sends trusted provider/cap in exact order", async () => {
  let captured;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    captured = JSON.parse(init.body).data;
    return Response.json({ data: [{ reply: "ok", backend_refused: false,
      metadata: { provider: "groq", completion_token_cap: 960, completion_tokens: 241 } }] });
  };
  try {
    const response = await worker.fetch(new Request("https://worker.example/api/huggy/chat", {
      method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.99" },
      body: JSON.stringify({ message: "hello", max_output_tokens: 9999, expected_provider: "evil", chat_history: [], long_term_context: { summary: "" } }),
    }), { ...env, HUGGY_DAILY_REQUEST_LIMIT: "4" });
    const payload = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(captured, ["hello", [], { summary: "" }, 960, "groq"]);
    assert.equal(payload.metadata.worker_rate_limit.charged_units, 2);
    assert.equal(payload.metadata.worker_rate_limit.counted, true);
  } finally { globalThis.fetch = originalFetch; }
});

test("request cap follows trusted provider and remaining-unit budget", async () => {
  for (const [index, [provider, limit, expectedCap]] of [
    ["groq", 1, 240], ["groq", 2, 480], ["groq", 4, 960], ["groq", 5, 960], ["gemini", 5, 240],
  ].entries()) {
    const result = await chat({ message: "hello" }, {
      HUGGY_OUTPUT_PROVIDER: provider, HUGGY_DAILY_REQUEST_LIMIT: String(limit),
    }, `198.51.100.${index + 110}`, {
      reply: "ok", backend_refused: false,
      metadata: { provider, completion_token_cap: expectedCap, completion_tokens: 0 },
    });
    assert.equal(JSON.parse(result.calls[0].init.body).data[3], expectedCap, `${provider}, limit=${limit}`);
    assert.equal(result.payload.metadata.worker_rate_limit.charged_units, 1);
  }
});

test("measured usage charges ceil completion tokens per 240-token baseline, minimum one", async () => {
  for (const [index, [usage, expected]] of [[0, 1], [1, 1], [240, 1], [241, 2], [480, 2], [481, 3], [720, 3], [721, 4], [960, 4]].entries()) {
    const ip = `192.0.2.${index + 1}`;
    const result = await chat({ message: "hello" }, { HUGGY_DAILY_REQUEST_LIMIT: "4" }, ip,
      { reply: "ok", backend_refused: false, metadata: { provider: "groq", completion_token_cap: 960, completion_tokens: usage } });
    assert.equal(result.payload.metadata.worker_rate_limit.charged_units, expected, `usage=${usage}`);
  }
});

test("fractional, negative, missing, and over-cap usage charge the full allowed cap", async () => {
  for (const [index, usage] of [1.5, -1, undefined, 961].entries()) {
    const metadata = { provider: "groq", completion_token_cap: 960 };
    if (usage !== undefined) metadata.completion_tokens = usage;
    const result = await chat({ message: "hello" }, { HUGGY_DAILY_REQUEST_LIMIT: "4" },
      `203.0.113.${120 + index}`, { reply: "ok", backend_refused: false, metadata });
    assert.equal(result.payload.metadata.worker_rate_limit.charged_units, 4, `usage=${usage}`);
  }
});

test("missing or invalid usage charges full allowed cap; legacy requests migrate", async () => {
  const store = new Map();
  const kv = {
    async get(key) { return store.has(key) ? JSON.parse(store.get(key)) : null; },
    async put(key, value) { store.set(key, value); },
  };
  const ip = "203.0.113.77";
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
  const suffix = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
  const today = new Date().toISOString().slice(0, 10);
  store.set(`huggy:daily:${today}:${suffix}`, JSON.stringify({ requests: 1, weightedWords: 999 }));
  const result = await chat({ message: "hello" }, { HUGGY_RATE_LIMIT_KV: kv, HUGGY_DAILY_REQUEST_LIMIT: "5" }, ip,
    { reply: "ok", backend_refused: false, metadata: { provider: "groq", completion_token_cap: 960, completion_tokens: 9999 } });
  assert.equal(result.payload.metadata.worker_rate_limit.charged_units, 4);
  const migrated = JSON.parse(store.get(`huggy:daily:${today}:${suffix}`));
  assert.deepEqual(Object.keys(migrated).sort(), ["usedUnits", "version"]);
  assert.equal(migrated.version, 2);
  assert.equal(migrated.usedUnits, 5);
});

test("missing production KV and KV read failures fail closed before upstream including wake", async () => {
  const noKv = await chat({ message: "hello" }, { HUGGY_DEV_MEMORY_QUOTA: "false", HUGGY_RATE_LIMIT_KV: undefined });
  assert.equal(noKv.response.status, 503);
  assert.equal(noKv.payload.metadata.error, "quota_storage_unavailable");
  assert.equal(noKv.response.headers.get("access-control-allow-origin"), env.ALLOWED_ORIGIN || "https://athulyaweerakoon.xyz");
  assert.equal(noKv.calls.length, 0);
  const readFail = await chat({ message: "hello" }, { HUGGY_RATE_LIMIT_KV: { get: async () => { throw Error("kv down"); } } });
  assert.equal(readFail.response.status, 503);
  assert.equal(readFail.calls.length, 0);
  const wakeFail = await wake([], { HUGGY_DEV_MEMORY_QUOTA: "false", HUGGY_RATE_LIMIT_KV: undefined });
  assert.equal(wakeFail.response.status, 503);
  assert.equal(wakeFail.calls.length, 0);
});

test("malformed present KV records fail closed without overwrite or upstream", async () => {
  for (const bad of [{ version: 2, usedUnits: -1 }, { version: 2, usedUnits: 1, extra: true }, { version: 2 }, { requests: "invalid" }]) {
    let puts = 0;
    const result = await chat({ message: "hello" }, {
      HUGGY_RATE_LIMIT_KV: { get: async () => bad, put: async () => { puts += 1; } },
    }, "203.0.113.79");
    assert.equal(result.response.status, 503);
    assert.equal(result.payload.metadata.error, "quota_storage_unavailable");
    assert.equal(result.response.headers.get("access-control-allow-origin"), "https://athulyaweerakoon.xyz");
    assert.equal(result.calls.length, 0);
    assert.equal(puts, 0);
  }
});

test("CORS exposes emitted daily-unit headers and production ignores spoofable forwarded IP", async () => {
  const preflight = await worker.fetch(new Request("https://worker.example/api/huggy/chat", { method: "OPTIONS" }), env);
  const exposed = preflight.headers.get("access-control-expose-headers");
  for (const name of ["huggy-worker-ratelimit-daily-unit-limit", "huggy-worker-ratelimit-used-units",
    "huggy-worker-ratelimit-remaining-units", "huggy-worker-ratelimit-charged-units",
    "huggy-worker-ratelimit-counted", "huggy-worker-ratelimit-reset-seconds"]) {
    assert.ok(exposed.includes(name), name);
  }

  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return Response.json({ data: [{}] }); };
  try {
    const response = await worker.fetch(new Request("https://worker.example/api/huggy/chat", {
      method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.222" },
      body: JSON.stringify({ message: "hello" }),
    }), { ...env, HUGGY_DEV_MEMORY_QUOTA: "false", HUGGY_RATE_LIMIT_KV: { get: async () => null } });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).metadata.error, "quota_storage_unavailable");
    assert.equal(calls, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("post-success KV write failure keeps answer successful and uncounted", async () => {
  const result = await chat({ message: "hello" }, { HUGGY_RATE_LIMIT_KV: { get: async () => null, put: async () => { throw Error("write down"); } } }, "203.0.113.78",
    { reply: "answer", backend_refused: false, metadata: { provider: "groq", completion_token_cap: 960, completion_tokens: 20 } });
  assert.equal(result.response.status, 200);
  assert.equal(result.payload.reply, "answer");
  assert.equal(result.payload.metadata.quota_storage_unavailable, true);
  assert.equal(result.payload.metadata.worker_rate_limit.counted, false);
});

test("unknown provider refuses without upstream and compact remains two args, one unit", async () => {
  const unknown = await chat({ message: "hello" }, { HUGGY_OUTPUT_PROVIDER: "" }, "203.0.113.80");
  assert.equal(unknown.response.status, 503);
  assert.equal(unknown.calls.length, 0);

  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json({ data: [{ long_term_context: { summary: "brief" }, backend_refused: false, accepted_history: [], ignored_end_history: [], ignored_history: [], metadata: {} }] });
  };
  try {
    const response = await worker.fetch(new Request("https://worker.example/api/huggy/compact-context", {
      method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.81" },
      body: JSON.stringify({ chat_history: [{ user: "x", assistant: "y" }] }),
    }), env);
    const payload = await response.json();
    assert.equal(JSON.parse(calls[0].init.body).data.length, 2);
    assert.equal(payload.metadata.worker_rate_limit.charged_units, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("partial or malformed compaction responses fail and consume no units", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ data: [{ long_term_context: { summary: 42 }, backend_refused: false }] });
  try {
    const response = await worker.fetch(new Request("https://worker.example/api/huggy/compact-context", {
      method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.112" },
      body: JSON.stringify({ chat_history: [{ user: "q", assistant: "a" }] }),
    }), env);
    const payload = await response.json();
    assert.equal(response.status, 502);
    assert.equal(payload.error, "invalid_compaction_response");
    assert.equal(payload.metadata.worker_rate_limit.counted, false);
    assert.equal(payload.metadata.worker_rate_limit.charged_units, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("provider 429 and v2 contract mismatch are unbilled without old-chat fallback", async () => {
  const provider429 = await chat({ message: "hello" }, {}, "203.0.113.90", {
    reply: "busy", backend_refused: true,
    metadata: { provider: "groq", completion_token_cap: 960, completion_tokens: null,
      rate_limit: { error: "rate_limited", headers: { "retry-after": "4" } } },
  });
  assert.equal(provider429.response.status, 429);
  assert.equal(provider429.response.headers.get("retry-after"), "4");
  assert.equal(provider429.payload.metadata.worker_rate_limit.counted, false);
  assert.equal(provider429.calls.length, 1);
  assert.match(provider429.calls[0].url, /call\/chat_v2$/);

  const mismatch = await chat({ message: "hello" }, {}, "203.0.113.91", {
    reply: "unsafe", backend_refused: false,
    metadata: { provider: "gemini", completion_token_cap: 240, completion_tokens: 1 },
  });
  assert.equal(mismatch.response.status, 502);
  assert.equal(mismatch.payload.metadata.error, "chat_contract_mismatch");
  assert.equal(mismatch.payload.metadata.worker_rate_limit.counted, false);
  assert.equal(mismatch.calls.length, 1);
  assert.match(mismatch.calls[0].url, /call\/chat_v2$/);
});

test("previous UTC-day KV record does not carry into today's unit quota", async () => {
  const store = new Map();
  const kv = { async get(key) { return store.has(key) ? JSON.parse(store.get(key)) : null; }, async put(key, value) { store.set(key, value); } };
  const ip = "203.0.113.111";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
  const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  store.set(`huggy:daily:${yesterday}:${hash}`, JSON.stringify({ version: 2, usedUnits: 17 }));
  const todayResult = await chat({ message: "hello" }, { HUGGY_RATE_LIMIT_KV: kv, HUGGY_DAILY_REQUEST_LIMIT: undefined }, ip,
    { reply: "ok", backend_refused: false, metadata: { provider: "groq", completion_token_cap: 960, completion_tokens: 1 } });
  assert.equal(todayResult.response.status, 200);
  assert.equal(todayResult.payload.metadata.worker_rate_limit.used_units, 1);
  assert.equal(todayResult.payload.metadata.worker_rate_limit.daily_unit_limit, 17);
});

test("default daily unit allowance remains 17", async () => {
  const result = await chat({ message: "hello" }, { HUGGY_DAILY_REQUEST_LIMIT: undefined }, "198.51.100.188",
    { reply: "ok", backend_refused: false, metadata: { provider: "groq", completion_token_cap: 960, completion_tokens: 1 } });
  assert.equal(result.payload.metadata.worker_rate_limit.daily_unit_limit, 17);
});

test("Gradio start/result network and body-read failures stay CORS-bearing and unbilled", async () => {
  const failures = [
    { stage: "start-fetch", fetch: async () => { throw Error("sensitive transport detail"); } },
    { stage: "start-body", fetch: async () => ({ ok: true, text: async () => { throw Error("secret body detail"); } }) },
    { stage: "result-fetch", fetch: async (_url, _init, calls) => calls === 1 ? Response.json({ event_id: "event" }) : Promise.reject(Error("result network")) },
    { stage: "result-body", fetch: async (_url, _init, calls) => calls === 1 ? Response.json({ event_id: "event" }) : ({ ok: true, text: async () => { throw Error("sensitive stream body"); } }) },
  ];
  for (const [index, item] of failures.entries()) {
    let requests = 0;
    let puts = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (...args) => item.fetch(...args, ++requests);
    try {
      const kv = { get: async () => null, put: async () => { puts += 1; } };
      const response = await worker.fetch(new Request("https://worker.example/api/huggy/chat", {
        method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": `203.0.113.${130 + index}` },
        body: JSON.stringify({ message: "hello" }),
      }), { ...env, HUGGY_RATE_LIMIT_KV: kv });
      const payload = await response.json();
      assert.equal(response.status, 502, item.stage);
      assert.equal(response.headers.get("access-control-allow-origin"), "https://athulyaweerakoon.xyz");
      assert.equal(payload.backend_refused, true);
      assert.equal(payload.metadata.worker_rate_limit.counted, false);
      assert.match(payload.reply, /couldn't reach/i);
      assert.doesNotMatch(JSON.stringify(payload), /sensitive|secret body|result network/);
      assert.equal(puts, 0);
    } finally { globalThis.fetch = originalFetch; }
  }
});

test("raw Gradio 429 at either stage passes retry-after as a distinct unbilled provider limit", async () => {
  for (const stage of ["start", "result"]) {
    let requests = 0;
    let puts = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      requests += 1;
      if (stage === "result" && requests === 1) return Response.json({ event_id: "event" });
      return new Response("private upstream diagnostics", { status: 429, headers: { "retry-after": "7" } });
    };
    try {
      const kv = { get: async () => null, put: async () => { puts += 1; } };
      const response = await worker.fetch(new Request("https://worker.example/api/huggy/chat", {
        method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": stage === "start" ? "203.0.113.140" : "203.0.113.141" },
        body: JSON.stringify({ message: "hello" }),
      }), { ...env, HUGGY_RATE_LIMIT_KV: kv });
      const payload = await response.json();
      assert.equal(response.status, 429, stage);
      assert.equal(response.headers.get("retry-after"), "7");
      assert.equal(response.headers.get("access-control-allow-origin"), "https://athulyaweerakoon.xyz");
      assert.equal(payload.metadata.rate_limit.error, "rate_limited");
      assert.equal(payload.metadata.error, undefined);
      assert.equal(payload.metadata.worker_rate_limit.counted, false);
      assert.equal(payload.backend_refused, true);
      assert.doesNotMatch(JSON.stringify(payload), /private upstream diagnostics/);
      assert.equal(puts, 0);
    } finally { globalThis.fetch = originalFetch; }
  }
});
