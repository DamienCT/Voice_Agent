# n8n + Voice Agent Integration Runbook (Exact Setup)

This document is tailored to your current app + workflow so n8n and the Voice Agent work reliably together.

## 1) Current exact values (from your setup)

- `N8N_WEBHOOK_URL`  
  `https://n8n.srv1191974.hstgr.cloud/webhook/f51984dc-7df2-4f56-9d75-e1525f09be50`
- `PUBLIC_BASE_URL`  
  `https://pretraditional-trimolecular-denny.ngrok-free.dev`
- Voice callback URL (computed from backend):  
  `https://pretraditional-trimolecular-denny.ngrok-free.dev/api/n8n/callback`
- Callback auth header (must be exact full value):  
  `X-VoiceAgent-Secret: ff5a049856b454523a5f8cfb511633ef146e0d50e2a2564f1a4e6e71d8795867`

## 2) What your Voice Agent sends to n8n

Your backend `POST /api/delegate` sends this JSON to your n8n webhook:

```json
{
  "schema_version": "voice-n8n.v1",
  "conversation_id": "<stable-per-browser-session>",
  "turn_id": "<unique-per-turn>",
  "timestamp_utc": "<iso>",
  "user": {
    "name": "Damien",
    "email": "damien@chemtech.mu",
    "handle": "@damien",
    "timezone": "Indian/Mauritius"
  },
  "realtime": {
    "transport": "webrtc",
    "model": "gpt-realtime",
    "session_id": "<if-available>"
  },
  "input": {
    "modality": "voice",
    "text": "<final-transcript>",
    "text_source": "realtime_transcription"
  },
  "routing": {
    "force_delegate": true,
    "delegate_reason": "trigger_phrase_detected|action_request"
  },
  "history": [
    {
      "role": "user|agent",
      "text": "...",
      "ts": "..."
    }
  ],
  "callback": {
    "mode": "async",
    "url": "https://pretraditional-trimolecular-denny.ngrok-free.dev/api/n8n/callback",
    "headers": {
      "X-VoiceAgent-Secret": "ff5a049856b454523a5f8cfb511633ef146e0d50e2a2564f1a4e6e71d8795867"
    }
  }
}
```

## 3) Required n8n behavior (contract)

### Immediate response to webhook

Return **immediately** (fast ACK) with one of:

```json
{ "mode": "direct", "say": "..." }
```

or

```json
{
  "mode": "accepted",
  "job_id": "<id>",
  "say_now": "Let me see what I can do.",
  "say_while_waiting": "Yep — I’m on it now. I’ll update you shortly."
}
```

### Async callback back to Voice Agent

Later, n8n must call:

- `POST https://pretraditional-trimolecular-denny.ngrok-free.dev/api/n8n/callback`
- Header:
  - `X-VoiceAgent-Secret: ff5a049856b454523a5f8cfb511633ef146e0d50e2a2564f1a4e6e71d8795867`

Body:

```json
{
  "conversation_id": "<same conversation_id from webhook input>",
  "job_id": "<same or derived id>",
  "status": "done",
  "say": "Final spoken result",
  "data": {}
}
```

## 4) Issues in your current workflow and exact fixes

You shared workflow `My workflow 3`. It is very close, but these fields must be corrected:

1. `Edit Fields -> callback` currently uses `{{$json.body.callback_url}}` (wrong path).  
   Must use `{{$json.body.callback.url}}`.
2. `AI Agent -> text` currently uses `{{$json.say_now}}` (not the user request).  
   Must use delegated user text from webhook payload.
3. `HTTP Request -> jsonBody` is currently blank fields.  
   Must map `conversation_id`, `job_id`, `say`.

## 5) Recommended node wiring (keep your existing nodes)

Use this flow:

1. `Webhook`
2. `Edit Fields`
3. `Respond to Webhook` (immediate ACK)
4. `AI Agent` (build final result text)
5. `HTTP Request` (callback to voice backend)

Your current connections already follow this pattern. Keep it.

## 6) Exact node settings

## Node A: Webhook

- Node: `Webhook`
- Method: `POST`
- Path: `f51984dc-7df2-4f56-9d75-e1525f09be50`
- Response mode: `Using Respond to Webhook Node` (`responseNode`)

Production URL should be:
`https://n8n.srv1191974.hstgr.cloud/webhook/f51984dc-7df2-4f56-9d75-e1525f09be50`

## Node B: Edit Fields (Set)

Replace assignments with:

```text
mode              = accepted
job_id            = {{ $json.body.conversation_id }}
say_now           = Let me see what I can do.
say_while_waiting = Yep — I’m on it now. I’ll update you shortly.
conversation_id   = {{ $json.body.conversation_id }}
turn_id           = {{ $json.body.turn_id }}
delegate_reason   = {{ $json.body.routing.delegate_reason }}
user_text         = {{ $json.body.input.text }}
callback_url      = {{ $json.body.callback.url }}
callback_secret   = {{ $json.body.callback.headers["X-VoiceAgent-Secret"] }}
```

Notes:

- Keep strings plain for `mode/say_now/say_while_waiting`.
- Use Expression mode for mapped fields.

## Node C: Respond to Webhook

- Respond with: `JSON`
- `responseBody` expression:

```javascript
={{
{
  mode: $json.mode,
  job_id: $json.job_id,
  say_now: $json.say_now,
  say_while_waiting: $json.say_while_waiting
}
}}
```

This is the ACK your voice client expects immediately.

## Node D: AI Agent

- Prompt type: `define`
- `text` expression (use actual user request):

```javascript
={{
`You are preparing a callback message for a voice assistant user.
User request: ${$item(0).$node["Edit Fields"].json.user_text}
Delegate reason: ${$item(0).$node["Edit Fields"].json.delegate_reason}

Return one concise spoken response in English about what was done or next step.
Do not output JSON.`
}}
```

- Model node can stay `gpt-4.1-mini`.

## Node E: HTTP Request (async callback)

- Method: `POST`
- URL expression:

```javascript
={{ $item(0).$node["Edit Fields"].json.callback_url || "https://pretraditional-trimolecular-denny.ngrok-free.dev/api/n8n/callback" }}
```

- Send Headers: `true`
- Header:
  - Name: `X-VoiceAgent-Secret`
  - Value expression:

```javascript
={{ $item(0).$node["Edit Fields"].json.callback_secret || "ff5a049856b454523a5f8cfb511633ef146e0d50e2a2564f1a4e6e71d8795867" }}
```

- Body type: `JSON`
- JSON body expression:

```javascript
={{
{
  conversation_id: $item(0).$node["Edit Fields"].json.conversation_id,
  job_id: $item(0).$node["Edit Fields"].json.job_id,
  status: "done",
  say: ($json.output || $json.text || "Done. I completed your request."),
  data: {
    turn_id: $item(0).$node["Edit Fields"].json.turn_id,
    delegate_reason: $item(0).$node["Edit Fields"].json.delegate_reason
  }
}
}}
```

## 7) Minimal “works every time” test plan

## Test 1: Webhook ACK

From terminal:

```bash
curl -X POST "https://n8n.srv1191974.hstgr.cloud/webhook/f51984dc-7df2-4f56-9d75-e1525f09be50" ^
  -H "Content-Type: application/json" ^
  -d "{\"conversation_id\":\"test-convo-1\",\"turn_id\":\"test-turn-1\",\"input\":{\"text\":\"ask your assistant to clean my outlook inbox\"},\"routing\":{\"delegate_reason\":\"trigger_phrase_detected\"},\"callback\":{\"url\":\"https://pretraditional-trimolecular-denny.ngrok-free.dev/api/n8n/callback\",\"headers\":{\"X-VoiceAgent-Secret\":\"ff5a049856b454523a5f8cfb511633ef146e0d50e2a2564f1a4e6e71d8795867\"}}}"
```

Expected immediate response:

- `mode=accepted`
- `job_id` set

## Test 2: Callback auth

In n8n execution of `HTTP Request`, confirm:

- URL is exactly callback URL
- Header name exactly `X-VoiceAgent-Secret`
- Header value is full secret (no `...`)

If wrong secret, backend returns `401 Unauthorized callback`.

## Test 3: End-to-end with voice app

1. Start voice app.
2. Say: `Can you reach out to the N8N agent and clean up my Outlook inbox?`
3. In voice app logs, expect:
   - `Routing decision: DELEGATE`
   - `Delegation triggered (...)`
4. In n8n, expect new execution on webhook.
5. In voice app, expect callback spoken result after n8n HTTP Request node runs.

## 8) Troubleshooting checklist

1. **Delegation never triggers**
   - Check frontend debug: must show `Routing decision: DELEGATE`.
   - If always LOCAL, inspect final transcript quality (mic noise / short fragments).

2. **n8n executes but no callback speech**
   - Confirm `conversation_id` in callback is the same incoming `conversation_id`.
   - Confirm callback URL points to your current `PUBLIC_BASE_URL`.

3. **401 Unauthorized callback**
   - Header must be exact full secret:
     - `X-VoiceAgent-Secret: ff5a049856b454523a5f8cfb511633ef146e0d50e2a2564f1a4e6e71d8795867`
   - No truncation, no spaces/newlines.

4. **Webhook returns but AI output is empty**
   - Check AI Agent output field in execution data.
   - If not `output`, adjust callback `say` mapping to actual field name.

## 9) Optional hardening (recommended)

1. Add an IF node after `Edit Fields`:
   - If no `user_text`, callback with `status=error` and short message.
2. Add timeout/retry in `HTTP Request` callback node:
   - Retry on 5xx/transient network failures.
3. Add an Error Trigger workflow to catch failed executions and callback with `status=error`.

---

If you want, I can also generate a corrected importable workflow JSON (`My workflow 3 fixed`) so you can import directly instead of editing nodes manually.
