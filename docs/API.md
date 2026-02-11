# Voice Agent API Reference

All endpoints require authentication (cookie `va_session`) unless noted.

---

## Authentication

### `POST /api/login`
**Auth:** None required

| Field | Type | Required | Max |
|-------|------|----------|-----|
| `username` | string | yes | - |
| `password` | string | yes | - |

**Response:** `{ "authenticated": true }`
Sets `va_session` HTTP-only cookie.

### `POST /api/logout`
**Response:** `{ "authenticated": false }`

### `GET /api/session`
**Auth:** None required
**Response:** `{ "authenticated": true/false, "bypass": true }` (bypass only when `BYPASS_LOGIN=true`)

---

## Health

### `GET /health`
**Auth:** None required

**Response:**
```json
{
  "timestamp": "2024-01-01T00:00:00.000Z",
  "status": "healthy",
  "openai_configured": true,
  "n8n_configured": true,
  "sse_client_count": 0,
  "cache_size": 5
}
```

Add `?deep=true` to ping OpenAI API.

---

## Voice Session

### `POST /api/realtime/token`
Creates an ephemeral OpenAI Realtime API session.

| Field | Type | Max |
|-------|------|-----|
| `model` | string | 100 chars |
| `voice` | string | 100 chars |

**Response:** `{ "client_secret": { "value": "..." }, "modalities": [...] }`

---

## Routing

### `POST /api/route`
Classifies user text into LOCAL, WEB_SEARCH, or DELEGATE.

| Field | Type | Required | Max |
|-------|------|----------|-----|
| `text` | string | yes | 2000 chars |
| `recent_user_window` | string | no | 2000 chars |
| `history` | array | no | 20 items |
| `delegate_context` | object | no | - |

**Response:**
```json
{
  "route": "LOCAL|WEB_SEARCH|DELEGATE",
  "reason": "action_request",
  "delegate_text": "",
  "web_query": ""
}
```

---

## Answers

### `POST /api/local-answer`
Gets a short spoken answer from OpenAI.

| Field | Type | Required | Max |
|-------|------|----------|-----|
| `text` | string | yes | 2000 chars |
| `history` | array | no | 20 items |

**Response:** `{ "ok": true, "answer": "..." }`

### `POST /api/web-search`
Answers using OpenAI web search.

| Field | Type | Required | Max |
|-------|------|----------|-----|
| `query` | string | yes | 1000 chars |
| `history` | array | no | 20 items |

**Response:** `{ "ok": true, "answer": "..." }`

---

## Delegation

### `POST /api/delegate`
Sends a task to n8n for processing.

| Field | Type | Required | Max |
|-------|------|----------|-----|
| `conversation_id` | string | yes | 200 chars |
| `session_id` | string | no | - |
| `transcript_text` | string | yes | 5000 chars |
| `delegate_reason` | string | no | 200 chars |
| `history` | array | no | 20 items |

**Response:** `{ "turn_id": "uuid", "mode": "accepted", "say_now": "..." }`

### `POST /api/n8n/callback`
**Auth:** `X-VoiceAgent-Secret` header (not cookie-based)

Receives async results from n8n.

| Field | Type | Required | Max |
|-------|------|----------|-----|
| `conversation_id` | string | yes | 200 chars |
| `job_id` | string | no | - |
| `status` | string | no | - |
| `say` | string | no | 10000 chars |
| `data` | object | no | - |

**Response:** `{ "ok": true }`

---

## Server-Sent Events

### `GET /api/events?conversation_id=<id>`
SSE stream for receiving async delegation results.

**Events:**
- `connected` — Connection established
- `delegate_result` — n8n callback data
- `ping` — Heartbeat (every 20s)
- `shutdown` — Server shutting down

---

## Error Responses

All errors follow: `{ "error": "message" }`

| Code | Meaning |
|------|---------|
| 400 | Invalid input |
| 401 | Authentication required |
| 408 | Request timeout |
| 429 | Rate limited |
| 500 | Internal error |
| 502 | n8n webhook error |
