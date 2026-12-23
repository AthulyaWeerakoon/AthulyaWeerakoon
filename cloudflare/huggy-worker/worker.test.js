import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";

const env = {
  HUGGY_SPACE_URL: "https://atleebugs-huggy.hf.space/",
  HUGGY_SPACE_REPO_ID: "AtleeBugs/Huggy",
  HUGGY_CLOUDFLARE_SECRET: "test-secret",
  HUGGY_DAILY_REQUEST_LIMIT: "100",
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
  const denied = await wake([], { HUGGY_DAILY_REQUEST_LIMIT: "1", HUGGY_DAILY_WEIGHTED_WORD_LIMIT: "1" });
  assert.equal(denied.response.status, 429);
  assert.equal(denied.calls.length, 0);
});

test("daily quota replies vary while retaining the Worker-specific 429 marker", async () => {
  const originalRandom = Math.random;
  try {
    const replies = [];
    for (const [index, random] of [0, 0.99].entries()) {
      Math.random = () => random;
      const result = await wake([], { HUGGY_DAILY_WEIGHTED_WORD_LIMIT: "1" }, `198.51.100.${index + 20}`);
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
  assert.match(calls[0].url, /gradio_api\/call\/chat$/);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["x-huggy-secret"], "test-secret");
  assert.match(calls[1].url, /gradio_api\/call\/chat\/e$/);
  assert.equal(calls[1].init.method, "GET");
});
