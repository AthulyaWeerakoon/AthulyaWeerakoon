# Huggy Cloudflare Worker

This Worker proxies the public portfolio frontend to the Huggy Hugging Face Space without exposing the shared secret in browser JavaScript.

## Endpoints

- `POST /api/huggy/wakeup`
- `POST /api/huggy/chat`
- `POST /api/huggy/compact-context`

The Worker injects `x-huggy-secret` before forwarding requests to the Space.

It also applies a per-IP daily fair-use budget before the request reaches Hugging Face. If the visitor is over budget, the Worker returns a Huggy-shaped `backend_refused: true` response itself, so the frontend can handle it like any other short-circuit response without spending Groq tokens.

The Worker also handles cheap request-validation short circuits before touching Hugging Face or KV:

- empty chat messages
- overlong chat messages
- overlong long-term context
- no-op context compaction requests with no history and no previous context

These responses keep Huggy's normal API shape but do not spend model tokens and do not count against the daily IP budget.

## Setup

Install Wrangler if needed:

```bash
npm install -g wrangler
```

Use `wrangler.toml.example` as a reference and manually merge the required settings into your local config. Do not overwrite an existing local `wrangler.toml`.

The tracked template sets `HUGGY_OUTPUT_PROVIDER = "groq"`. Set it to `"gemini"` only when the Space's trusted `HUGGY_PROVIDER` is Gemini. If missing or unknown, chat safely refuses before calling the Space. `HUGGY_DAILY_REQUEST_LIMIT` is a per-IP daily baseline-unit limit (default 17); one unit is 240 completion tokens. Groq may be asked for up to four units in one answer, bounded by remaining units. Gemini stays at 240 tokens.

Use the Space app URL, not `https://huggingface.co/spaces/AtleeBugs/Huggy`.

Create a KV namespace for daily per-IP counters:

```bash
wrangler kv namespace create HUGGY_RATE_LIMIT_KV
```

Copy the returned namespace id into `wrangler.toml`:

```toml
[[kv_namespaces]]
binding = "HUGGY_RATE_LIMIT_KV"
id = "your-kv-namespace-id"
```

Quota uses approximate per-IP accounting in KV, keyed by hashed client IP and UTC date. Records use `{version:2,usedUnits}`; same-day legacy `{requests,...}` entries migrate with `usedUnits=requests`. Each successful chat/compaction costs at least one unit. Measured Groq usage is rounded up per 240 completion tokens; if usage is missing or invalid, the Worker charges the full allowed cap. Refusals and upstream errors are uncharged; wake checks cost zero. KV read/modify/write is not atomic, so overlapping requests or cross-region delay can overspend or undercount; this is a fair-use guard, not a strict spend limit.

Production requires the `HUGGY_RATE_LIMIT_KV` binding. Missing KV or a preflight read error returns CORS-bearing `503 quota_storage_unavailable` without an upstream call, including wake checks. In-memory counters are enabled only with `HUGGY_DEV_MEMORY_QUOTA = "true"` in a development/test environment; do not configure that flag in production. A post-answer KV write failure preserves the answer and reports `counted: false` plus `quota_storage_unavailable` metadata.

Wake-up is deliberately asynchronous across the Worker and browser. The Worker uses public GET checks for the Space root and Hugging Face runtime status; it never invokes a Gradio wake-up endpoint. Pending states return `202` with `retry-after`, and the portfolio retries with backoff.

Wake-up is a Worker-only POST endpoint: it validates `HUGGY_SPACE_URL` and
`HUGGY_SPACE_REPO_ID`, then GETs the public Space root followed by the public
Hugging Face Hub runtime API. Neither GET sends credentials. Readiness requires
a usable root response and `runtime.stage` to be `RUNNING`; the Worker never
POSTs to Gradio for wake-up. Pending responses include `retry-after`,
`x-huggy-wakeup-state`, and `metadata.runtime_stage` / `metadata.reason`.
Configure `HUGGY_SPACE_REPO_ID` as `owner/repo`; optional
`HUGGY_PUBLIC_ROOT_TIMEOUT_MS` and `HUGGY_HUB_TIMEOUT_MS` default to 8000 and
10000 milliseconds.

The Worker commits units only after a successful v2 chat or compaction response. Backend refusals, upstream errors (including provider 429), and wake checks are uncharged. Chat responses must match the trusted provider and requested cap in Space metadata; a mismatch is rejected and never retried through legacy `chat`.

Set the same shared secret you configured in the Hugging Face Space:

```bash
wrangler secret put HUGGY_CLOUDFLARE_SECRET
```

Run locally:

```bash
wrangler dev
```

Deploy:

```bash
wrangler deploy
```

## Test Locally

Wake Huggy:

```bash
curl -i -X POST http://127.0.0.1:8787/api/huggy/wakeup
```

Ask a question:

```bash
curl -i -X POST http://127.0.0.1:8787/api/huggy/chat \
  -H "content-type: application/json" \
  --data '{
    "message": "What can you tell me about Athulya security engineering?",
    "chat_history": [],
    "long_term_context": {"summary": ""}
  }'
```

The JSON body includes `metadata.rate_limit.headers` when Huggy receives Groq rate-limit headers.

The Worker also copies those headers onto the HTTP response when available:

- `x-ratelimit-limit-requests`
- `x-ratelimit-limit-tokens`
- `x-ratelimit-remaining-requests`
- `x-ratelimit-remaining-tokens`
- `x-ratelimit-reset-requests`
- `x-ratelimit-reset-tokens`
- `retry-after`

It also mirrors them with a `huggy-` prefix, for example `huggy-x-ratelimit-remaining-tokens`, so frontend code can read them even if another layer later uses the original header names.

For chat, compaction, and wake checks, `metadata.worker_rate_limit` contains only `provider`, `daily_unit_limit`, `used_units`, `remaining_units`, `charged_units`, `counted`, `reset_seconds`, and `reset_at`. Worker headers mirror the unit counters (`huggy-worker-ratelimit-daily-unit-limit`, `...-used-units`, `...-remaining-units`, `...-charged-units`, `...-counted`, and `...-reset-seconds`). Provider rate-limit headers remain separately copied from Huggy.

When the Worker blocks a visitor for the daily IP budget, it returns HTTP `429`, a `retry-after` header, and the same Huggy-style response shape:

```json
{
  "reply": "You've been hanging with me for an awfully long time today...",
  "backend_refused": true,
  "accepted_history": [],
  "forwarded_history": [],
  "ignored_history": [],
  "metadata": {
    "error": "worker_daily_rate_limited"
  }
}
```

## Frontend Payloads

Chat:

```json
{
  "message": "What did Athulya do at WSO2?",
  "chat_history": [
    {"user": "Tell me about Athulya", "assistant": "Athulya is..."}
  ],
  "long_term_context": {"summary": ""}
}
```

Compact context:

```json
{
  "chat_history": [
    {"user": "Tell me about Athulya", "assistant": "Athulya is..."}
  ],
  "previous_long_term_context": {"summary": ""}
}
```

Long-message marker:

```json
{
  "type": "message_too_long",
  "preview": "User pasted a long explanation about WSO2, security, AI, writing, and portfolio mechanics.",
  "refusal": "That message is too long for me to handle."
}
```
