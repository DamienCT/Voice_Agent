# Voice Agent (OpenAI Realtime + n8n)

A real-time voice assistant powered by OpenAI's Realtime API (WebRTC) with n8n workflow delegation. Speak naturally, get instant answers for general questions, web searches for current events, and automated task delegation for actions like email, calendar, and file management.

## Architecture

```
Browser (vanilla JS)          Server (Express)              External
┌──────────────────┐    ┌─────────────────────────┐    ┌──────────────┐
│  WebRTC Audio  ◄─┼────┼── OpenAI Realtime API   │    │  OpenAI API  │
│  SSE Client    ◄─┼────┼── SSE Push Events       │    │  (GPT models)│
│  REST Calls   ───┼────┼── /api/* Endpoints       │    └──────────────┘
└──────────────────┘    │                         │    ┌──────────────┐
                        │  Route Classifier        │    │  n8n         │
                        │  LRU Response Cache      │    │  (webhooks)  │
                        │  Session Auth            │────│              │
                        └─────────────────────────┘    └──────────────┘
```

**Request flow:** User speaks → OpenAI transcribes → route classifier decides LOCAL / WEB_SEARCH / DELEGATE → appropriate handler responds → answer spoken back via Realtime API.

**Key components:**
- `server.js` — Express app with all route handlers and middleware
- `lib/` — Extracted modules: `utils.js`, `routing.js`, `cache.js`, `sse.js`
- `config/` — OpenAI config and shared constants
- `public/` — Vanilla JS frontend with WebRTC audio, SSE, and login UI

## Prerequisites

- Node.js 22+ (see `.nvmrc`)
- OpenAI API key with Realtime API access
- n8n instance with webhook endpoint (for task delegation)

## Quick Start

```bash
# Install dependencies
npm install

# Copy environment config
cp .env.example .env
# Edit .env with your API keys and settings

# Start development server (auto-reload)
npm run dev

# Or start production server
npm start
```

Open `http://localhost:3000` and log in with the credentials from your `.env` file (default: `admin` / `voiceagent2024`).

## Authentication

The app includes a session-based login system with HTTP-only cookies.

| Variable | Default | Description |
|----------|---------|-------------|
| `LOGIN_USERNAME` | `admin` | Login username |
| `LOGIN_PASSWORD` | `voiceagent2024` | Login password |
| `BYPASS_LOGIN` | `false` | Set `true` to skip authentication (dev/debug) |
| `SESSION_SECRET` | random | Session signing secret (set a fixed 64+ hex string in production) |

- **Development:** Set `BYPASS_LOGIN=true` to skip the login screen
- **Production:** Set strong credentials and `BYPASS_LOGIN=false`

## Expose Callback URL (ngrok)

If your dev server is not publicly reachable, expose port 3000 for n8n callbacks:

```bash
ngrok http 3000
```

Set `PUBLIC_BASE_URL` in `.env` to the ngrok HTTPS URL (e.g. `https://abcd-1234.ngrok-free.app`) and restart the server.

## Development

```bash
npm run dev          # Start with auto-reload (nodemon)
npm run lint         # Run ESLint
npm run lint:fix     # Auto-fix lint issues
npm run format       # Format with Prettier
npm test             # Run unit tests
npm run test:watch   # Run tests in watch mode
```

## Testing

Tests use the Node.js built-in test runner (`node:test`):

```bash
npm test
```

Test files are in `tests/unit/`:
- `utils.test.js` — Text processing, JSON parsing, input validation
- `routing.test.js` — Route classification heuristics
- `cache.test.js` — LRU cache eviction and TTL behavior

## Docker Deployment

```bash
# Build image
docker build -t voice-agent .

# Run container
docker run -d \
  --name voice-agent \
  --env-file .env \
  -p 3000:3000 \
  --restart unless-stopped \
  voice-agent

# Or with docker-compose
docker-compose up -d
```

Verify: `curl http://localhost:3000/health`

## PM2 Deployment

```bash
npm install -g pm2
pm2 start ecosystem.config.js --env production
pm2 save && pm2 startup
```

## Environment Variables

### Required

| Variable | Description |
|----------|-------------|
| `OPENAI_API_KEY` | OpenAI API key |
| `N8N_WEBHOOK_URL` | n8n webhook endpoint |
| `VOICE_AGENT_SHARED_SECRET` | Shared secret for n8n callback authentication |
| `PUBLIC_BASE_URL` | Public URL of this server (must be reachable by n8n) |

### Authentication

| Variable | Default | Description |
|----------|---------|-------------|
| `LOGIN_USERNAME` | `admin` | Login username |
| `LOGIN_PASSWORD` | `voiceagent2024` | Login password |
| `BYPASS_LOGIN` | `false` | Skip authentication |
| `SESSION_SECRET` | random | Session signing secret |

### Server

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | Server port |
| `NODE_ENV` | `development` | Environment (`development` / `production`) |
| `LOG_LEVEL` | `info` | Log level (`debug` / `info` / `warn` / `error`) |
| `ALLOWED_ORIGINS` | `http://localhost:3000` | CORS allowed origins (comma-separated) |

### OpenAI Models

| Variable | Default | Description |
|----------|---------|-------------|
| `OPENAI_REALTIME_MODEL` | `gpt-realtime` | Realtime voice model |
| `OPENAI_VOICE` | `alloy` | Voice for speech output |
| `OPENAI_ROUTE_MODEL` | `gpt-5.2-codex` | Primary route classifier model |
| `OPENAI_ROUTE_FALLBACK_MODEL` | `gpt-4.1-mini` | Fallback route classifier |
| `OPENAI_LOCAL_MODEL` | `gpt-5.2-codex` | Primary local answer model |
| `OPENAI_LOCAL_FALLBACK_MODEL` | `gpt-4.1-mini` | Fallback local answer model |
| `OPENAI_WEB_MODEL` | `gpt-5.2-codex` | Primary web search model |
| `OPENAI_WEB_FALLBACK_MODEL` | `gpt-4.1-mini` | Fallback web search model |

See `.env.example` for the complete list including token limits and transcription settings.

## API Reference

See [docs/API.md](docs/API.md) for full endpoint documentation.

Key endpoints:
- `POST /api/login` — Authenticate
- `POST /api/realtime/token` — Get ephemeral OpenAI session token
- `POST /api/route` — Classify user intent (LOCAL / WEB_SEARCH / DELEGATE)
- `POST /api/local-answer` — Get a spoken answer from OpenAI
- `POST /api/web-search` — Answer using web search
- `POST /api/delegate` — Send task to n8n
- `GET /api/events` — SSE stream for async delegation results
- `GET /health` — Health check (add `?deep=true` for OpenAI connectivity test)

## n8n Integration

The backend sends delegation requests to `N8N_WEBHOOK_URL` with:
- Schema version `voice-n8n.v1`
- `conversation_id`, `turn_id`, user metadata, transcript, history
- Callback target: `PUBLIC_BASE_URL/api/n8n/callback`
- Auth header: `X-VoiceAgent-Secret`

Expected n8n response:
- Direct: `{ "mode": "direct", "say": "..." }`
- Async: `{ "mode": "accepted", "job_id": "...", "say_now": "..." }`

Async callback to `/api/n8n/callback`:
- `{ "conversation_id": "...", "status": "done|error", "say": "..." }`

## Production Checklist

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for the full deployment guide.

- [ ] Set `NODE_ENV=production`
- [ ] Set `BYPASS_LOGIN=false` with strong credentials
- [ ] Set random `SESSION_SECRET` (64+ hex chars)
- [ ] Set `ALLOWED_ORIGINS` to your production domain
- [ ] Ensure HTTPS via reverse proxy
- [ ] Set all required environment variables

## Notes

- Voice I/O uses the OpenAI Realtime API via WebRTC
- Spoken output is rendered through controlled `response.create` calls to keep speech aligned with app turns
- Session and callback routing are in-memory only (no database required)
- Single-process architecture (in-memory state prevents clustering)
- Requires a modern browser with WebRTC + microphone permissions
