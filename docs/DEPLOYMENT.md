# Deployment Guide

## Pre-Deploy Checklist

- [ ] Set `NODE_ENV=production`
- [ ] Set `BYPASS_LOGIN=false`
- [ ] Set strong `LOGIN_PASSWORD`
- [ ] Set random `SESSION_SECRET` (64+ hex chars)
- [ ] Set `ALLOWED_ORIGINS` to your production domain
- [ ] Ensure HTTPS is configured (reverse proxy or load balancer)
- [ ] Set `OPENAI_API_KEY`
- [ ] Set `N8N_WEBHOOK_URL` and `VOICE_AGENT_SHARED_SECRET`
- [ ] Set `PUBLIC_BASE_URL` to your production URL

## Docker Deployment

```bash
# Build
docker build -t voice-agent .

# Run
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
# Install PM2 globally
npm install -g pm2

# Start in production mode
pm2 start ecosystem.config.js --env production

# Save process list for auto-restart
pm2 save
pm2 startup
```

## Nginx Reverse Proxy

```nginx
server {
    listen 443 ssl http2;
    server_name voiceagent.example.com;

    ssl_certificate     /etc/ssl/certs/voiceagent.crt;
    ssl_certificate_key /etc/ssl/private/voiceagent.key;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # SSE support
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 86400s;
    }
}
```

## Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `OPENAI_API_KEY` | yes | - | OpenAI API key |
| `N8N_WEBHOOK_URL` | yes | - | n8n webhook endpoint |
| `VOICE_AGENT_SHARED_SECRET` | yes | - | Shared secret for n8n callbacks |
| `PUBLIC_BASE_URL` | yes | - | Public URL of this server |
| `LOGIN_USERNAME` | no | admin | Login username |
| `LOGIN_PASSWORD` | no | voiceagent2024 | Login password |
| `BYPASS_LOGIN` | no | false | Skip authentication |
| `SESSION_SECRET` | no | random | Session signing secret |
| `ALLOWED_ORIGINS` | no | localhost:3000 | CORS allowed origins (comma-separated) |
| `NODE_ENV` | no | development | Environment (development/production) |
| `LOG_LEVEL` | no | info | Log level (debug/info/warn/error) |
| `PORT` | no | 3000 | Server port |

## Monitoring

- **Health check:** `GET /health` (200 = healthy)
- **Deep check:** `GET /health?deep=true` (verifies OpenAI connectivity)
- **Logs:** JSON structured logs to stdout (pipe to your log aggregator)
