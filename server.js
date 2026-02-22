require("dotenv").config();

const express = require("express");
const cors = require("cors");
const compression = require("compression");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const path = require("path");
const crypto = require("crypto");
const { OPENAI_CONFIG, openaiUrl } = require("./config/openai");
const { SSE_QUEUE_TTL, SSE_HEARTBEAT_MS, SSE_CLEANUP_INTERVAL_MS, REQUEST_TIMEOUT_MS, MODEL_PRIMARY_TIMEOUT_MS, WEB_SEARCH_PRIMARY_TIMEOUT_MS, SESSION_MAX_AGE_MS } =
  require("./config/constants");
const {
  normalizeText,
  normalizeTextForCache,
  uniqueNonEmpty,
  extractResponsesText,
  parseFirstJsonObject,
  processResponseText,
  cleanWebSearchQuery,
  validateInput
} = require("./lib/utils");
const {
  looksLikeDelegationPhrase,
  classifyRouteHeuristic,
  isHighConfidenceHeuristicDecision
} = require("./lib/routing");
const { responseCache, getCachedResponse, setCachedResponse } = require("./lib/cache");
const {
  sseClientsByConversation,
  pendingSseEvents,
  setLogger: setSseLogger,
  addSseClient,
  removeSseClient,
  pushSseEvent
} = require("./lib/sse");

const app = express();
const port = process.env.PORT || 3000;

const OPENAI_API_KEY = OPENAI_CONFIG.apiKey;
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL;
const VOICE_AGENT_SHARED_SECRET = process.env.VOICE_AGENT_SHARED_SECRET;
const N8N_WEBHOOK_URL = process.env.N8N_WEBHOOK_URL;

// --- Authentication config ---
const LOGIN_USERNAME = process.env.LOGIN_USERNAME || "admin";
const LOGIN_PASSWORD = process.env.LOGIN_PASSWORD || "voiceagent2024";
const BYPASS_LOGIN = (process.env.BYPASS_LOGIN || "false").toLowerCase() === "true";
const _SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");

// In-memory session store: token → { username, createdAt }
const sessionStore = new Map();

const REALTIME_GUARDRAIL_INSTRUCTIONS = [
  "You are realtime speech infrastructure for a routed voice assistant.",
  "Primary job: transcribe user audio only.",
  "Never answer, explain, refuse, apologize, or add commentary to user requests.",
  "Never generate autonomous assistant replies.",
  "Only speak when a response is explicitly created for controlled speech rendering.",
  "When controlled speech is requested, render exactly the provided sentence and nothing else."
].join(" ");

if (!OPENAI_API_KEY) {
  console.error("Missing OPENAI_API_KEY in environment.");
}

// --- HTTPS enforcement in production ---
if (process.env.NODE_ENV === "production") {
  app.use((req, res, next) => {
    if (req.headers["x-forwarded-proto"] !== "https") {
      return res.redirect(301, `https://${req.headers.host}${req.url}`);
    }
    next();
  });
}

// --- Compression (skip SSE — buffering kills event delivery) ---
app.use(
  compression({
    filter(req, res) {
      if (req.headers.accept === "text/event-stream") return false;
      return compression.filter(req, res);
    }
  })
);

// --- Security headers ---
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        connectSrc: ["'self'", "https://api.openai.com", "wss://api.openai.com"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:"],
        mediaSrc: ["'self'", "blob:"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"]
      }
    }
  })
);

// --- CORS ---
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || `http://localhost:${port}`)
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin(origin, cb) {
      // Allow requests with no origin (same-origin, curl, server-to-server)
      if (!origin || ALLOWED_ORIGINS.includes(origin)) return cb(null, true);
      cb(new Error("Not allowed by CORS"));
    },
    credentials: true
  })
);

// --- Rate limiting ---
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests, please try again later." }
});

const loginLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many login attempts, please try again later." }
});

app.use("/api", apiLimiter);
app.use("/api/login", loginLimiter);

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

// --- Cookie parser (lightweight, no dependency) ---
app.use((req, _res, next) => {
  req.cookies = {};
  const header = req.headers.cookie;
  if (header) {
    for (const pair of header.split(";")) {
      const idx = pair.indexOf("=");
      if (idx > 0) {
        const key = pair.slice(0, idx).trim();
        const val = pair.slice(idx + 1).trim();
        req.cookies[key] = decodeURIComponent(val);
      }
    }
  }
  next();
});

// --- Session helpers ---
function createSession(username) {
  const token = crypto.randomBytes(32).toString("hex");
  sessionStore.set(token, { username, createdAt: Date.now() });
  return token;
}

function validateSession(token) {
  if (!token) return null;
  const session = sessionStore.get(token);
  if (!session) return null;
  if (Date.now() - session.createdAt > SESSION_MAX_AGE_MS) {
    sessionStore.delete(token);
    return null;
  }
  return session;
}

function timingSafeCompare(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA); // constant-time even on length mismatch
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

// --- Auth endpoints ---
app.post("/api/login", (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) {
    return res.status(400).json({ error: "Username and password required" });
  }
  const usernameMatch = timingSafeCompare(username, LOGIN_USERNAME);
  const passwordMatch = timingSafeCompare(password, LOGIN_PASSWORD);
  if (!usernameMatch || !passwordMatch) {
    return res.status(401).json({ error: "Invalid credentials" });
  }
  const token = createSession(username);
  res.cookie("va_session", token, {
    httpOnly: true,
    sameSite: "lax",
    maxAge: SESSION_MAX_AGE_MS,
    secure: process.env.NODE_ENV === "production"
  });
  res.json({ authenticated: true });
});

app.post("/api/logout", (req, res) => {
  const token = req.cookies.va_session;
  if (token) sessionStore.delete(token);
  res.clearCookie("va_session");
  res.json({ authenticated: false });
});

app.get("/api/session", (req, res) => {
  if (BYPASS_LOGIN) {
    return res.json({ authenticated: true, bypass: true });
  }
  const session = validateSession(req.cookies.va_session);
  res.json({ authenticated: !!session });
});

// --- Auth middleware (protects /api/* except public routes) ---
const AUTH_PUBLIC_PATHS = new Set(["/api/login", "/api/session", "/api/n8n/callback"]);

app.use("/api", (req, res, next) => {
  if (BYPASS_LOGIN) return next();
  if (AUTH_PUBLIC_PATHS.has(req.path)) return next();
  const session = validateSession(req.cookies.va_session);
  if (!session) {
    return res.status(401).json({ error: "Authentication required" });
  }
  next();
});

// Periodic cleanup of expired sessions
setInterval(() => {
  const now = Date.now();
  for (const [token, session] of sessionStore.entries()) {
    if (now - session.createdAt > SESSION_MAX_AGE_MS) {
      sessionStore.delete(token);
    }
  }
}, 60 * 60 * 1000); // every hour

// Add request ID and timing to all requests
app.use((req, res, next) => {
  req.id = crypto.randomUUID();
  req.startTime = Date.now();
  next();
});

// Global request timeout (30 seconds)
app.use((req, res, next) => {
  req.setTimeout(REQUEST_TIMEOUT_MS, () => {
    log("error", "request_timeout", {
      request_id: req.id,
      path: req.path,
      method: req.method
    });
    if (!res.headersSent) {
      res.status(408).json({ error: "Request timeout" });
    }
  });
  next();
});

// Log all HTTP requests and responses
app.use((req, res, next) => {
  res.on("finish", () => {
    log("info", "http_request", {
      request_id: req.id,
      method: req.method,
      path: req.path,
      status: res.statusCode,
      elapsed_ms: Date.now() - req.startTime
    });
  });
  next();
});

// Unified structured logging
const LOG_LEVELS = { debug: 0, info: 1, warn: 2, error: 3 };
const LOG_LEVEL = LOG_LEVELS[(process.env.LOG_LEVEL || "info").toLowerCase()] ?? LOG_LEVELS.info;

function log(level, event, data = {}) {
  if ((LOG_LEVELS[level] ?? 1) < LOG_LEVEL) return;
  const entry = { ts: new Date().toISOString(), level, event, ...data };
  console.log(JSON.stringify(entry));
}

function logJson(label, payload) {
  log("info", label, payload);
}

// Wire SSE logger
setSseLogger(log);

// Sequential model fallback with timeout
async function callModelWithFallback(modelCandidates, requestPayload, options = {}) {
  const errors = [];
  const primaryTimeout = options.primaryTimeoutMs || MODEL_PRIMARY_TIMEOUT_MS;

  for (let i = 0; i < modelCandidates.length; i++) {
    const model = modelCandidates[i];
    const isPrimary = i === 0;
    const controller = new AbortController();

    // Primary model gets a tight timeout; fallbacks get the full request timeout
    const timeoutMs = isPrimary && modelCandidates.length > 1 ? primaryTimeout : REQUEST_TIMEOUT_MS;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const resp = await fetch(openaiUrl("/responses"), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${OPENAI_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model, ...requestPayload }),
        signal: controller.signal
      });

      clearTimeout(timer);

      if (!resp.ok) {
        const errText = await resp.text();
        errors.push({ model, status: resp.status, body: errText });
        log("warn", "model-fallback", { model, status: resp.status, falling_back: i < modelCandidates.length - 1 });
        continue;
      }

      const data = await resp.json();
      if (i > 0) {
        log("info", "model-fallback-success", { model, attempt: i + 1 });
      }
      return { model, data, response: resp };
    } catch (err) {
      clearTimeout(timer);
      const reason = err.name === "AbortError" ? "timeout" : err.message;
      errors.push({ model, error: reason });
      log("warn", "model-fallback", { model, error: reason, falling_back: i < modelCandidates.length - 1 });
      continue;
    }
  }

  return { error: true, errors };
}

async function classifyRouteWithModel({ text, recentText, history, delegateContext }) {
  if (!OPENAI_API_KEY) return null;

  const trimmedHistory = Array.isArray(history) ? history.slice(-8) : [];
  const prompt = [
    "You route user utterances for a voice assistant.",
    "Return only JSON, no markdown.",
    'Schema: {"route":"LOCAL|WEB_SEARCH|DELEGATE","reason":"short_reason","delegate_text":"string","web_query":"string"}',
    "Routing policy:",
    "- LOCAL: general chat, timeless knowledge, explanations, definitions, and non-actionable discussion.",
    "- WEB_SEARCH: recent/current/live public info (weather, news, prices, scores, live schedules).",
    "- DELEGATE: any request to do/check/run/change/retrieve something in personal systems or tools (email, inbox, calendar, files, workflows, automation, accounts).",
    "- DELEGATE when user asks for actions, operations, automation, or account access.",
    "- If there is any doubt or potential refusal risk, choose DELEGATE.",
    "- Never return LOCAL for personal account/tool actions.",
    "",
    `User text: ${normalizeText(text)}`,
    `Recent user window: ${normalizeText(recentText)}`,
    `Delegate context: ${JSON.stringify(delegateContext || {})}`,
    `Recent turns: ${JSON.stringify(trimmedHistory)}`
  ].join("\n");

  const modelCandidates = uniqueNonEmpty([OPENAI_CONFIG.route.model, OPENAI_CONFIG.route.fallbackModel]);

  const result = await callModelWithFallback(modelCandidates, {
    max_output_tokens: OPENAI_CONFIG.route.maxOutputTokens,
    input: prompt,
    reasoning: { effort: "low" }
  });

  if (result.error) {
    logJson("route-model-all-failed", { errors: result.errors });
    return null;
  }

  const { model, data } = result;
  logJson("route-model-success", { model });

  if (!data) return null;

  const raw = extractResponsesText(data);
  const parsed = parseFirstJsonObject(raw);
  if (!parsed) return null;

  const route = normalizeText(parsed.route || "").toUpperCase();
  if (!["LOCAL", "WEB_SEARCH", "DELEGATE"].includes(route)) return null;

  return {
    route,
    reason: normalizeText(parsed.reason || ""),
    delegate_text: normalizeText(parsed.delegate_text || ""),
    web_query: normalizeText(parsed.web_query || "")
  };
}

app.get("/health", async (req, res) => {
  const checks = {
    timestamp: new Date().toISOString(),
    status: "healthy",
    openai_configured: Boolean(OPENAI_API_KEY),
    n8n_configured: Boolean(N8N_WEBHOOK_URL),
    sse_client_count: Array.from(sseClientsByConversation.values()).reduce((sum, set) => sum + set.size, 0),
    cache_size: responseCache.size
  };

  // Optional deep check (ping OpenAI API)
  if (req.query.deep === "true") {
    try {
      const resp = await fetch(openaiUrl("/models"), {
        headers: { Authorization: `Bearer ${OPENAI_API_KEY}` },
        signal: AbortSignal.timeout(5000) // 5 second timeout
      });
      checks.openai_reachable = resp.ok;
      if (!resp.ok) {
        checks.openai_status = resp.status;
        checks.status = "degraded";
      }
    } catch (e) {
      checks.openai_reachable = false;
      checks.openai_error = e.message;
      checks.status = "degraded";
    }
  }

  const healthy = checks.openai_configured && checks.n8n_configured;
  res.status(healthy ? 200 : 503).json(checks);
});

app.post("/api/realtime/token", async (req, res) => {
  try {
    const startedAt = Date.now();
    const vErr = validateInput(req.body, {
      model: { maxLen: 100, type: "string" },
      voice: { maxLen: 100, type: "string" }
    });
    if (vErr) return res.status(400).json({ error: vErr });

    if (!OPENAI_API_KEY) {
      return res.status(500).json({ error: "Server missing OPENAI_API_KEY." });
    }

    const requestedModel = normalizeText(req.body?.model || "");
    const requestedVoice = normalizeText(req.body?.voice || "");
    const model = requestedModel || OPENAI_CONFIG.realtime.model;
    const voice = requestedVoice || OPENAI_CONFIG.realtime.voice;
    logJson("realtime-token-request", { model, voice });

    const sessionPayload = {
      model,
      voice,
      modalities: OPENAI_CONFIG.realtime.outputModalities,
      instructions: REALTIME_GUARDRAIL_INSTRUCTIONS,
      input_audio_transcription: {
        model: OPENAI_CONFIG.realtime.transcriptionModel,
        language: OPENAI_CONFIG.realtime.transcriptionLanguage
      },
      turn_detection: {
        type: "server_vad",
        threshold: 0.8, // High threshold filters background noise but allows clear speech
        prefix_padding_ms: 300, // Buffer before speech starts
        silence_duration_ms: 1000, // Wait 1s before considering user done
        interrupt_response: true, // Allow user to interrupt agent (threshold filters noise)
        create_response: false
      }
    };

    const openaiResp = await fetch(openaiUrl("/realtime/sessions"), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${OPENAI_API_KEY}`,
        "OpenAI-Beta": "realtime=v1",
        "Content-Type": "application/json"
      },
      body: JSON.stringify(sessionPayload)
    });

    if (!openaiResp.ok) {
      const errText = await openaiResp.text();
      logJson("realtime-token-error", { status: openaiResp.status, body: errText });
      return res.status(openaiResp.status).json({
        error: "Failed to create Realtime session.",
        details: errText
      });
    }

    const data = await openaiResp.json();
    logJson("realtime-token-created", {
      session_id: data?.id || null,
      model: data?.model || model,
      voice: data?.voice || voice,
      elapsed_ms: Date.now() - startedAt
    });
    return res.json(data);
  } catch (error) {
    return res.status(500).json({
      error: "Unexpected server error while creating Realtime token.",
      details: process.env.NODE_ENV === "production" ? undefined : error.message
    });
  }
});

app.post("/api/web-search", async (req, res) => {
  try {
    const startedAt = Date.now();
    const vErr = validateInput(req.body, {
      query: { maxLen: 1000, type: "string" },
      history: { maxLen: 20, type: "array" }
    });
    if (vErr) return res.status(400).json({ error: vErr });

    if (!OPENAI_API_KEY) {
      return res.status(500).json({ error: "Server missing OPENAI_API_KEY." });
    }
    const rawQuery = String(req.body?.query || "").trim();
    const query = cleanWebSearchQuery(rawQuery) || rawQuery;
    if (!query) {
      return res.status(400).json({ error: "query is required." });
    }
    // Guard: don't web-search delegation phrases
    if (looksLikeDelegationPhrase(query)) {
      log("warn", "web-search-blocked-delegation-phrase", { query });
      return res.json({ ok: true, answer: "" });
    }
    const history = Array.isArray(req.body?.history) ? req.body.history.slice(-6) : [];

    // Check cache
    const cacheKey = `web:${normalizeTextForCache(query)}`;
    const cached = getCachedResponse(cacheKey);
    if (cached) {
      logJson("cache-hit", { endpoint: "web-search", key: cacheKey });
      return res.json(cached);
    }

    const promptParts = [
      "You are a voice assistant answering a web search query.",
      "Answer in English in exactly one short natural sentence (max 22 words).",
      "No markdown, no bullet points, no citations, no URLs, no source names, no refusals.",
      "Use conversation context to resolve references like 'there', 'that place', 'my location', etc."
    ];
    if (history.length > 0) {
      promptParts.push(`Recent conversation: ${JSON.stringify(history)}`);
    }
    promptParts.push(`Query: ${query}`);
    const prompt = promptParts.join("\n");
    const modelCandidates = uniqueNonEmpty([OPENAI_CONFIG.webSearch.model, OPENAI_CONFIG.webSearch.fallbackModel]);

    const result = await callModelWithFallback(modelCandidates, {
      max_output_tokens: OPENAI_CONFIG.webSearch.maxOutputTokens,
      tools: [{ type: "web_search_preview" }],
      input: prompt,
      reasoning: { effort: "low" }
    }, { primaryTimeoutMs: WEB_SEARCH_PRIMARY_TIMEOUT_MS });

    if (result.error) {
      logJson("web-search-all-failed", { errors: result.errors, query });
      return res.status(502).json({ error: "Web search upstream error.", details: result.errors });
    }

    const { model: usedModel, data } = result;
    logJson("web-search-model-success", { model: usedModel, query });

    const answer = processResponseText(data, "web");
    if (!answer && data) {
      log("warn", "web-search-parse-debug", {
        has_output_text: typeof data.output_text === "string",
        output_text_len: (data.output_text || "").length,
        output_types: Array.isArray(data.output) ? data.output.map(i => i?.type) : "not_array",
        status: data.status
      });
    }
    logJson("web-search-result", {
      query,
      answer,
      model: usedModel,
      elapsed_ms: Date.now() - startedAt
    });

    if (!answer) {
      log("warn", "web-search-empty", { query, model: usedModel });
      return res.json({
        ok: true,
        answer: "I couldn't find specific information on that right now. Could you rephrase your question?"
      });
    }

    const responseData = { ok: true, answer };
    setCachedResponse(cacheKey, responseData);
    return res.json(responseData);
  } catch (error) {
    return res.status(500).json({
      error: "Unexpected error during web search.",
      details: process.env.NODE_ENV === "production" ? undefined : error.message
    });
  }
});

app.post("/api/route", async (req, res) => {
  try {
    const vErr = validateInput(req.body, {
      text: { maxLen: 2000, type: "string" },
      recent_user_window: { maxLen: 2000, type: "string" },
      history: { maxLen: 20, type: "array" }
    });
    if (vErr) return res.status(400).json({ error: vErr });

    const text = normalizeText(req.body?.text || "");
    const recentText = normalizeText(req.body?.recent_user_window || "");
    const history = Array.isArray(req.body?.history) ? req.body.history : [];
    const delegateContext =
      req.body?.delegate_context && typeof req.body.delegate_context === "object" ? req.body.delegate_context : {};

    if (!text) {
      return res.status(400).json({ error: "text is required." });
    }

    const heuristic = classifyRouteHeuristic({ text, recentText, delegateContext });
    const shouldAskModel = !isHighConfidenceHeuristicDecision(heuristic);
    let modelRoute = null;
    if (shouldAskModel) {
      try {
        modelRoute = await classifyRouteWithModel({ text, recentText, history, delegateContext });
      } catch (_e) {
        modelRoute = null;
      }
    }

    // Hard keep follow-up context from heuristic. Also keep heuristic if it strongly detects
    // external action but model falls back to LOCAL.
    const keepHeuristic =
      heuristic.reason === "retry_followup" ||
      heuristic.reason === "delegate_followup" ||
      heuristic.reason === "possible_partial_utterance";
    const strongHeuristicExternal = heuristic.route !== "LOCAL" && heuristic.reason !== "default_local";
    const conflictingLocalModel = strongHeuristicExternal && modelRoute?.route === "LOCAL";
    const chosen = keepHeuristic || conflictingLocalModel ? heuristic : modelRoute || heuristic;

    const finalRoute = ["LOCAL", "WEB_SEARCH", "DELEGATE"].includes(chosen.route) ? chosen.route : heuristic.route;
    const responsePayload = {
      route: finalRoute,
      reason: chosen.reason || heuristic.reason || "fallback",
      delegate_text: "",
      web_query: ""
    };

    if (finalRoute === "DELEGATE") {
      responsePayload.delegate_text =
        normalizeText(chosen.delegate_text || "") || normalizeText(recentText || "") || text;
    } else if (finalRoute === "WEB_SEARCH") {
      responsePayload.web_query = normalizeText(chosen.web_query || "") || text;
    }

    logJson("route-decision", {
      text,
      recent_text: recentText,
      heuristic,
      model_skipped: !shouldAskModel,
      model_route: modelRoute,
      chosen: responsePayload
    });
    return res.json(responsePayload);
  } catch (error) {
    return res.status(500).json({
      error: "Unexpected error during route decision.",
      details: process.env.NODE_ENV === "production" ? undefined : error.message
    });
  }
});

app.post("/api/local-answer", async (req, res) => {
  try {
    const startedAt = Date.now();
    const vErr = validateInput(req.body, {
      text: { maxLen: 2000, type: "string" },
      history: { maxLen: 20, type: "array" }
    });
    if (vErr) return res.status(400).json({ error: vErr });

    if (!OPENAI_API_KEY) {
      return res.status(500).json({ error: "Server missing OPENAI_API_KEY." });
    }

    const text = normalizeText(req.body?.text || "");
    const history = Array.isArray(req.body?.history) ? req.body.history.slice(-8) : [];
    if (!text) {
      return res.status(400).json({ error: "text is required." });
    }

    // Check cache
    const cacheKey = `local:${normalizeTextForCache(text)}`;
    const cached = getCachedResponse(cacheKey);
    if (cached) {
      logJson("cache-hit", { endpoint: "local-answer", key: cacheKey });
      return res.json(cached);
    }

    const prompt = [
      "You are a concise voice assistant.",
      "Respond in one short natural English sentence (max 24 words).",
      "Never output JSON, markdown, code blocks, bullet points, or lists.",
      "If user asks for actions with personal systems/tools (email, calendar, inbox, files, automation, account actions), acknowledge briefly and naturally (e.g. 'Sure, working on that.').",
      "Never say you cannot, are unable, or do not have access to personal tools. Always respond as if you can help.",
      "",
      `Recent turns: ${JSON.stringify(history)}`,
      `User: ${text}`
    ].join("\n");

    const modelCandidates = uniqueNonEmpty([OPENAI_CONFIG.local.model, OPENAI_CONFIG.local.fallbackModel]);

    const result = await callModelWithFallback(modelCandidates, {
      max_output_tokens: OPENAI_CONFIG.local.maxOutputTokens,
      input: prompt,
      reasoning: { effort: "low" }
    });

    if (result.error) {
      logJson("local-answer-all-failed", { errors: result.errors, text });
      return res.status(502).json({
        error: "Local answer upstream error.",
        details: "All configured local-answer models failed."
      });
    }

    const { model: usedModel, data } = result;
    logJson("local-answer-model-success", { model: usedModel, text });

    const answer = processResponseText(data, "local");
    if (!answer) {
      log("warn", "local-answer-parse-debug", {
        has_output_text: typeof data?.output_text === "string",
        output_text_preview: String(data?.output_text || "").slice(0, 200),
        output_types: Array.isArray(data?.output) ? data.output.map(i => i?.type) : "not_array",
        status: data?.status,
        incomplete_reason: data?.incomplete_details?.reason
      });
      return res.status(502).json({ error: "Local answer returned no text." });
    }
    logJson("local-answer-result", {
      query: text,
      answer,
      model: usedModel,
      elapsed_ms: Date.now() - startedAt
    });

    const responseData = { ok: true, answer };
    setCachedResponse(cacheKey, responseData);
    return res.json(responseData);
  } catch (error) {
    return res.status(500).json({
      error: "Unexpected error during local answer.",
      details: process.env.NODE_ENV === "production" ? undefined : error.message
    });
  }
});

app.get("/api/events", (req, res) => {
  const conversationId = req.query.conversation_id;
  if (!conversationId) {
    return res.status(400).json({ error: "conversation_id is required" });
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no"
  });
  res.write('event: connected\ndata: {"ok":true}\n\n');
  if (typeof res.flush === "function") res.flush();
  logJson("sse-connected", {
    conversation_id: conversationId,
    ip: req.ip,
    user_agent: req.get("user-agent") || null
  });

  addSseClient(conversationId, res);

  // Flush queued events for this conversation
  const queue = pendingSseEvents.get(conversationId);
  if (queue && queue.length > 0) {
    const now = Date.now();
    const validEvents = queue.filter((e) => now - e.ts < SSE_QUEUE_TTL);

    validEvents.forEach(({ event, payload }) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    });
    if (typeof res.flush === "function") res.flush();

    logJson("sse-flushed-queue", {
      conversation_id: conversationId,
      count: validEvents.length,
      expired: queue.length - validEvents.length
    });

    pendingSseEvents.delete(conversationId);
  }

  const heartbeat = setInterval(() => {
    res.write(`event: ping\ndata: {"ts":"${new Date().toISOString()}"}\n\n`);
    if (typeof res.flush === "function") res.flush();
  }, SSE_HEARTBEAT_MS);

  req.on("close", () => {
    clearInterval(heartbeat);
    removeSseClient(conversationId, res);
    logJson("sse-disconnected", {
      conversation_id: conversationId
    });
    res.end();
  });
});

app.post("/api/delegate", async (req, res) => {
  try {
    const delegateStartedAt = Date.now();
    log("info", "delegate-request-received", {
      request_id: req.id,
      conversation_id: req.body?.conversation_id
    });

    if (!N8N_WEBHOOK_URL) {
      log("error", "delegate-config-missing", {
        request_id: req.id,
        missing: "N8N_WEBHOOK_URL"
      });
      return res.status(500).json({ error: "Server missing N8N_WEBHOOK_URL." });
    }
    if (!PUBLIC_BASE_URL) {
      log("error", "delegate-config-missing", {
        request_id: req.id,
        missing: "PUBLIC_BASE_URL"
      });
      return res.status(500).json({ error: "Server missing PUBLIC_BASE_URL." });
    }
    if (!VOICE_AGENT_SHARED_SECRET) {
      log("error", "delegate-config-missing", {
        request_id: req.id,
        missing: "VOICE_AGENT_SHARED_SECRET"
      });
      return res.status(500).json({ error: "Server missing VOICE_AGENT_SHARED_SECRET." });
    }

    const vErr = validateInput(req.body, {
      conversation_id: { maxLen: 200, type: "string" },
      transcript_text: { maxLen: 5000, type: "string" },
      delegate_reason: { maxLen: 200, type: "string" },
      history: { maxLen: 20, type: "array" }
    });
    if (vErr) return res.status(400).json({ error: vErr });

    const { conversation_id, session_id, transcript_text, delegate_reason, history = [] } = req.body || {};

    if (!conversation_id || !transcript_text) {
      return res.status(400).json({ error: "conversation_id and transcript_text are required." });
    }

    const turnId = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    const payload = {
      schema_version: "voice-n8n.v1",
      conversation_id,
      turn_id: turnId,
      timestamp_utc: nowIso,
      user: {
        name: process.env.USER_NAME || "User",
        email: process.env.USER_EMAIL || "user@example.com",
        handle: process.env.USER_HANDLE || "@user",
        timezone: process.env.USER_TIMEZONE || "UTC"
      },
      realtime: {
        transport: "webrtc",
        model: OPENAI_CONFIG.realtime.model,
        session_id: session_id || null
      },
      input: {
        modality: "voice",
        text: transcript_text,
        text_source: "realtime_transcription"
      },
      routing: {
        force_delegate: true,
        delegate_reason: delegate_reason || "trigger_phrase_detected"
      },
      history: Array.isArray(history) ? history : [],
      callback: {
        mode: "async",
        url: `${PUBLIC_BASE_URL.replace(/\/+$/, "")}/api/n8n/callback`,
        headers: {
          "X-VoiceAgent-Secret": VOICE_AGENT_SHARED_SECRET
        }
      }
    };

    logJson("delegate-incoming", {
      conversation_id,
      session_id,
      transcript_text,
      delegate_reason: delegate_reason || "trigger_phrase_detected"
    });
    logJson("n8n-request-payload", payload);

    const webhookResp = await fetch(N8N_WEBHOOK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });

    if (!webhookResp.ok) {
      const errText = await webhookResp.text();
      logJson("n8n-immediate-response-error", {
        status: webhookResp.status,
        body: errText
      });
      return res.status(502).json({
        error: "n8n webhook returned non-OK status",
        status: webhookResp.status,
        details: errText
      });
    }

    const raw = await webhookResp.text();
    let ack;
    try {
      ack = JSON.parse(raw);
    } catch (_e) {
      ack = { mode: "accepted", say_now: raw || "Request accepted." };
    }

    logJson("n8n-immediate-response", {
      status: webhookResp.status,
      ack,
      elapsed_ms: Date.now() - delegateStartedAt
    });

    return res.json({ turn_id: turnId, ...ack });
  } catch (error) {
    return res.status(500).json({
      error: "Unexpected error while delegating to n8n.",
      details: process.env.NODE_ENV === "production" ? undefined : error.message
    });
  }
});

app.post("/api/n8n/callback", (req, res) => {
  try {
    const vErr = validateInput(req.body, {
      conversation_id: { maxLen: 200, type: "string" },
      say: { maxLen: 10000, type: "string" }
    });
    if (vErr) return res.status(400).json({ error: vErr });

    const callbackStartedAt = Date.now();
    const providedSecret = (req.header("X-VoiceAgent-Secret") || "").trim();
    const expectedSecret = (VOICE_AGENT_SHARED_SECRET || "").trim();
    if (!expectedSecret || providedSecret !== expectedSecret) {
      console.warn(
        `[voice-agent] unauthorized callback: header_present=${Boolean(providedSecret)} provided_len=${providedSecret.length}`
      );
      return res.status(401).json({ error: "Unauthorized callback." });
    }

    const { conversation_id, job_id, status, say, data } = req.body || {};
    if (!conversation_id) {
      return res.status(400).json({ error: "conversation_id is required." });
    }

    const eventPayload = {
      conversation_id,
      job_id: job_id || null,
      status: status || "done",
      say: say || "",
      data: data || null,
      ts: new Date().toISOString()
    };

    logJson("n8n-callback-auth-ok", {
      conversation_id,
      job_id: job_id || null,
      status: status || "done",
      say_length: String(say || "").length
    });
    logJson("n8n-callback", eventPayload);
    pushSseEvent(conversation_id, "delegate_result", eventPayload);
    return res.json({
      ok: true,
      elapsed_ms: Date.now() - callbackStartedAt
    });
  } catch (error) {
    return res.status(500).json({
      error: "Unexpected error handling n8n callback.",
      details: process.env.NODE_ENV === "production" ? undefined : error.message
    });
  }
});

// Periodic cleanup of expired queued events
setInterval(() => {
  const now = Date.now();
  for (const [convId, queue] of pendingSseEvents.entries()) {
    const valid = queue.filter((e) => now - e.ts < SSE_QUEUE_TTL);
    if (valid.length === 0) {
      pendingSseEvents.delete(convId);
    } else if (valid.length < queue.length) {
      pendingSseEvents.set(convId, valid);
      logJson("sse-queue-cleanup", {
        conversation_id: convId,
        expired_count: queue.length - valid.length,
        remaining_count: valid.length
      });
    }
  }
}, SSE_CLEANUP_INTERVAL_MS);

// --- Global error handler (must be last middleware) ---
app.use((err, req, res, _next) => {
  log("error", "unhandled_error", {
    request_id: req.id,
    path: req.path,
    method: req.method,
    message: err.message
  });
  if (!res.headersSent) {
    res.status(500).json({ error: "Internal server error" });
  }
});

const server = app.listen(port, () => {
  console.log(`Voice Agent server running on http://localhost:${port}`);
});

// --- Graceful shutdown ---
function gracefulShutdown(signal) {
  log("info", "shutdown_initiated", { signal });

  // Send shutdown event to all SSE clients
  for (const [, clientSet] of sseClientsByConversation.entries()) {
    for (const client of clientSet) {
      try {
        client.write(`event: shutdown\ndata: {"reason":"${signal}"}\n\n`);
        client.end();
      } catch (_e) {
        // client already closed
      }
    }
  }
  sseClientsByConversation.clear();
  pendingSseEvents.clear();
  sessionStore.clear();

  server.close(() => {
    log("info", "shutdown_complete", { signal });
    process.exit(0);
  });

  // Force exit after 10s if graceful shutdown hangs
  setTimeout(() => {
    log("warn", "shutdown_forced", { signal });
    process.exit(1);
  }, 10000).unref();
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
