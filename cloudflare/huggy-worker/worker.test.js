import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";

const env = {
  HUGGY_SPACE_URL: "https://space.example/path/",
  HUGGY_CLOUDFLARE_SECRET: "do-not-leak-this",
};

async function run({ responses, rejectStart, endpoint = "wakeup", kv, body: requestBody } = {}) {
  const calls = [];
  const previousFetch = globalThis.fetch;
  let index = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (rejectStart && url.includes("/gradio_api/call/")) throw rejectStart;
    const next = responses[index++];
    if (typeof next === "function") return next(input, init);
    return next || new Response("", { status: 204 });
  };
  try {
    const response = await worker.fetch(new Request(`https://worker.example/api/huggy/${endpoint}`, {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "192.0.2.10" },
      body: JSON.stringify(requestBody || (endpoint === "wakeup" ? {} : { message: "hello" })),
    }), { ...env, ...(kv ? { HUGGY_RATE_LIMIT_KV: kv } : {}) });
    return { response, payload: await response.json(), calls };
  } finally {
    globalThis.fetch = previousFetch;
  }
}

function assertPublicRoot(call) {
  assert.equal(call.url, "https://space.example/");
  assert.equal(call.url.includes(env.HUGGY_CLOUDFLARE_SECRET), false);
  assert.equal(call.init.method, "GET");
  assert.equal(call.init.redirect, "manual");
  assert.deepEqual(Object.keys(call.init).sort(), ["method", "redirect", "signal"]);
  assert.equal(JSON.stringify(call.init).includes(env.HUGGY_CLOUDFLARE_SECRET), false);
}

test("wakeup GETs public root before authenticated POST and preserves pending metadata", async () => {
  const { response, payload, calls } = await run({ responses: [
    new Response("root", { status: 206 }),
    new Response("warming", { status: 503, headers: { "retry-after": "7" } }),
  ] });
  assert.equal(response.status, 202);
  assert.equal(response.headers.get("retry-after"), "7");
  assert.equal(response.headers.get("x-huggy-wakeup-state"), "waking");
  assert.equal(payload.metadata.upstream_status, 503);
  assert.equal(calls.length, 2);
  assertPublicRoot(calls[0]);
  assert.match(calls[1].url, /\/gradio_api\/call\/wakeup$/);
  assert.equal(calls[1].init.method, "POST");
  assert.equal(calls[1].init.headers["x-huggy-secret"], env.HUGGY_CLOUDFLARE_SECRET);
});

test("root failures and timeout are ignored and authenticated POST still proceeds", async (t) => {
  for (const root of [
    () => { throw new TypeError("offline"); },
    new Response("forbidden", { status: 403 }),
    (_input, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
    }),
  ]) {
    await t.test(String(root), async () => {
      const result = await run({ responses: [root, Response.json({ ready: true })] });
      assert.equal(result.response.status, 200);
      assert.equal(result.payload.ready, true);
      assert.equal(result.calls.length, 2);
      assertPublicRoot(result.calls[0]);
      assert.match(result.calls[1].url, /\/gradio_api\/call\/wakeup$/);
      if (String(root).includes("init.signal")) {
        assert.equal(result.calls[0].init.signal.aborted, true);
      }
    });
  }
});

test("start timeout and 503 do not cause a second root GET", async () => {
  const timed = await run({ rejectStart: Object.assign(new Error("timeout"), { name: "AbortError" }) });
  assert.equal(timed.response.status, 202);
  assert.equal(timed.calls.length, 2);
  assertPublicRoot(timed.calls[0]);
  const unavailable = await run({ responses: [new Response("root"), new Response("", { status: 503 })] });
  assert.equal(unavailable.response.status, 202);
  assert.equal(unavailable.calls.length, 2);
  assertPublicRoot(unavailable.calls[0]);
});

test("non-wakeup endpoints and denied wakeup quota do not GET root", async (t) => {
  const chat = await run({ endpoint: "chat", responses: [new Response("failure", { status: 503 })] });
  assert.equal(chat.calls.length, 1);
  for (const status of [401, 403, 429, 502]) {
    await t.test(`wakeup start status ${status}`, async () => {
      const result = await run({ responses: [
        new Response("root"),
        new Response(JSON.stringify({ error: `upstream-${status}` }), { status }),
      ] });
      assert.equal(result.calls.length, 2);
      assertPublicRoot(result.calls[0]);
      assert.match(result.calls[1].url, /\/gradio_api\/call\/wakeup$/);
      if (status === 401 || status === 403) {
        assert.equal(result.response.status, 502);
        assert.equal(result.payload.status, status);
      } else {
        assert.equal(result.response.status, 202);
        assert.equal(result.payload.metadata.upstream_status, status);
      }
    });
  }
  const compact = await run({ endpoint: "compact-context", body: { chat_history: [{ role: "user", content: "hello" }] }, responses: [new Response("failure", { status: 503 })] });
  assert.equal(compact.calls.length, 1);
  const values = new Map();
  const kv = {
    async get(key) { return values.get(key) || null; },
    async put(key, value) { values.set(key, JSON.parse(value)); },
  };
  const denied = await run({ kv: { ...kv, async get() { return { requests: 10_000, weightedWords: 10_000_000 }; } } });
  assert.equal(denied.response.status, 429);
  assert.equal(denied.calls.length, 0);
});

test("successful wakeup SSE follows root GET and POST; budget checks are not counted", async () => {
  const values = new Map();
  const kv = {
    async get(key) { return values.get(key) || null; },
    async put(key, value) { values.set(key, JSON.parse(value)); },
  };
  const result = await run({ kv, responses: [
    new Response("root"),
    Response.json({ event_id: "evt" }),
    new Response('data: [{"ready":true}]\n', { status: 200 }),
  ] });
  assert.equal(result.payload.ready, true);
  assert.equal(result.payload.metadata.worker_rate_limit.counted, false);
  assert.equal(values.size, 0);
  assert.equal(result.calls.length, 3);
  assertPublicRoot(result.calls[0]);
  assert.match(result.calls[1].url, /\/gradio_api\/call\/wakeup$/);
  assert.match(result.calls[2].url, /\/evt$/);
});
