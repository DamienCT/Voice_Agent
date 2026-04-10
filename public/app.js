// --- Auth: check session on page load ---
const loginSection = document.getElementById("loginSection");
const loginForm = document.getElementById("loginForm");
const loginError = document.getElementById("loginError");
const logoutBtn = document.getElementById("logoutBtn");

(async function checkAuth() {
  try {
    const res = await fetch("/api/session");
    const data = await res.json();
    if (data.authenticated) {
      showApp();
    } else {
      showLogin();
    }
  } catch (_e) {
    showLogin();
  }
})();

function showLogin() {
  loginSection.classList.remove("hidden");
  document.getElementById("assistantCard").classList.add("hidden");
}

function showApp() {
  loginSection.classList.add("hidden");
  document.getElementById("assistantCard").classList.remove("hidden");
}

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.classList.add("hidden");
  const username = document.getElementById("loginUsername").value.trim();
  const password = document.getElementById("loginPassword").value;
  try {
    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (data.authenticated) {
      showApp();
    } else {
      loginError.textContent = data.error || "Login failed";
      loginError.classList.remove("hidden");
    }
  } catch (_e) {
    loginError.textContent = "Network error. Please try again.";
    loginError.classList.remove("hidden");
  }
});

logoutBtn.addEventListener("click", async () => {
  try {
    await fetch("/api/logout", { method: "POST" });
  } catch (_e) {
    // ignore
  }
  showLogin();
});

// --- Global error boundary ---
window.onerror = function (msg, src, line, col, err) {
  console.error("[voice-agent] uncaught error:", msg, src, line, col, err);
};
window.onunhandledrejection = function (event) {
  console.error("[voice-agent] unhandled rejection:", event.reason);
};

// --- Toast notifications ---
function showToast(message, type) {
  var container = document.getElementById("toastContainer");
  if (!container) return;
  var el = document.createElement("div");
  el.className = "toast" + (type ? " toast-" + type : "");
  el.textContent = message;
  container.appendChild(el);
  setTimeout(function () {
    if (el.parentNode) el.parentNode.removeChild(el);
  }, 4000);
}

// --- Network connectivity indicator ---
var offlineBanner = null;
window.addEventListener("offline", function () {
  if (offlineBanner) return;
  offlineBanner = document.createElement("div");
  offlineBanner.className = "offline-banner";
  offlineBanner.textContent = "You are offline. Reconnecting when network is available...";
  document.body.prepend(offlineBanner);
  showToast("Connection lost", "error");
});
window.addEventListener("online", function () {
  if (offlineBanner) {
    offlineBanner.remove();
    offlineBanner = null;
  }
  showToast("Back online", "");
});

// --- Main app ---
const assistantCardEl = document.getElementById("assistantCard");
const startBtn = document.getElementById("startBtn");
const micBtn = document.getElementById("micBtn");
const devToggleBtn = document.getElementById("devToggleBtn");
const statusEl = document.getElementById("status");
const statusHintEl = document.getElementById("statusHint");
const speakingStateEl = document.getElementById("speakingState");
const conversationIdEl = document.getElementById("conversationId");
const liveBufferEl = document.getElementById("liveBuffer");
const conversationLogEl = document.getElementById("conversationLog");
const devPanelEl = document.getElementById("devPanel");
const agentLogEl = document.getElementById("agentLog");
const fallbackTextEl = document.getElementById("fallbackText");
const sendFallbackBtn = document.getElementById("sendFallbackBtn");

let pc = null;
let dc = null;
let localStream = null;
let sse = null;
let remoteAudioEl = null;
let realtimeSessionId = null;
let conversationId = createUuid();
let micEnabled = false;
let delegationInFlight = false;
let currentStatus = "IDLE";
let sessionStarted = false;
let lastDelegatedIntent = { signature: "", ts: 0 };
let suppressRealtimeOutput = true;
let lastAppliedMicCaptureState = null;
let activeRealtimeResponse = false;
let activeRealtimeResponseTs = 0;
let realtimeSpeakingSince = 0;
let sseReconnectAttempts = 0;
let sseReconnectTimer = null;
let processingSpeakQueue = false;
let speakQueueDrainTimer = null;
const TRACE_REALTIME_EVENTS = new URLSearchParams(window.location.search).get("traceRealtime") === "1";
const TRACE_REALTIME_DELTAS = new URLSearchParams(window.location.search).get("traceDeltas") === "1";
const pendingRealtimeSpeakQueue = [];
const pendingControlledSpeakIds = new Set();
const activeControlledResponseIds = new Set();

const speakingSources = new Set();
const history = [];
const userLiveBuffers = new Map();
const finalizedUserTurnKeys = new Set();
const finalizedAgentTurnKeys = new Set();

// Minimal delegation context (for tracking last delegation, not retry logic)
const lastDelegateContext = {
  requestText: "",
  reason: "",
  ts: 0,
  jobId: "",
  lastStatus: "",
  lastSay: ""
};

let currentUserLiveText = "";
let currentAgentLiveText = "";
let lastUserFinalized = { text: "", ts: 0 };
let lastAgentFinalized = { text: "", ts: 0 };
// Constants loaded from /constants.js: USER_CONTEXT_WINDOW_MS, DELEGATION_DEDUP_MS, AGENT_DUPLICATE_WINDOW_MS, etc.
const DELEGATE_TERMINAL_STATUSES = new Set([
  "done",
  "success",
  "completed",
  "complete",
  "error",
  "failed",
  "cancelled",
  "canceled",
  "timeout",
  "timed_out"
]);
const DELEGATE_PROGRESS_STATUSES = new Set([
  "accepted",
  "queued",
  "pending",
  "in_progress",
  "running",
  "working",
  "processing",
  "started",
  "progress"
]);

const DEFAULT_REALTIME_MODEL = "gpt-realtime";
const DEFAULT_REALTIME_VOICE = "alloy";
const DEFAULT_TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe";
const DEFAULT_TRANSCRIBE_LANGUAGE = "en";

const STATUS_META = {
  IDLE: { label: "Idle", hint: "Start a session to begin.", uiState: "idle" },
  CONNECTING: { label: "Connecting", hint: "Setting up realtime voice.", uiState: "thinking" },
  LISTENING: { label: "Listening", hint: "Speak naturally.", uiState: "listening" },
  PAUSED: { label: "Mic Off", hint: "Tap MIC to continue listening.", uiState: "idle" },
  THINKING: { label: "Asking assistant", hint: "Delegating your request.", uiState: "thinking" },
  WAITING: { label: "Waiting for result", hint: "Assistant is working in n8n.", uiState: "waiting" },
  DONE: { label: "Done", hint: "Ready for your next request.", uiState: "done" },
  ERROR: { label: "Error", hint: "Open Dev panel for details.", uiState: "error" }
};

if (conversationIdEl) {
  conversationIdEl.textContent = conversationId;
}
renderLiveBuffer();
setStatus("IDLE");
updateSessionButton(false);

startBtn.addEventListener("click", onStartStopClick);
micBtn.addEventListener("click", toggleMic);
if (sendFallbackBtn) {
  sendFallbackBtn.addEventListener("click", onFallbackSend);
}
devToggleBtn.addEventListener("click", toggleDevPanel);

function setStatus(statusKey, hintOverride) {
  const meta = STATUS_META[statusKey] || STATUS_META.IDLE;
  currentStatus = statusKey;
  statusEl.textContent = meta.label;
  statusHintEl.textContent = hintOverride || meta.hint;
  assistantCardEl.dataset.uiState = meta.uiState;
}

function updateMicVisual() {
  micBtn.classList.toggle("is-listening", micEnabled);
}

function updateSessionButton(isStarted) {
  sessionStarted = isStarted;
  startBtn.textContent = isStarted ? "Stop Session" : "Start Session";
  startBtn.classList.toggle("is-stop", isStarted);
  startBtn.classList.remove("is-connecting");
  startBtn.disabled = false;
}

function toggleDevPanel() {
  const willShow = devPanelEl.classList.contains("hidden");
  devPanelEl.classList.toggle("hidden", !willShow);
  devToggleBtn.textContent = willShow ? "Hide Dev" : "Dev";
}

function appendDebugLog(text) {
  if (!text) return;
  const div = document.createElement("div");
  div.className = "log-item";
  div.textContent = `[${new Date().toLocaleTimeString()}] ${text}`;
  agentLogEl.appendChild(div);
  agentLogEl.scrollTop = agentLogEl.scrollHeight;
}

function appendConversationTurn(role, text) {
  if (!text) return;
  const bubble = document.createElement("article");
  bubble.className = `message message-${role}`;

  const textNode = document.createElement("div");
  textNode.textContent = text;
  bubble.appendChild(textNode);

  const meta = document.createElement("span");
  meta.className = "message-meta";
  meta.textContent = `${role === "user" ? "You" : "Assistant"} - ${new Date().toLocaleTimeString()}`;
  bubble.appendChild(meta);

  conversationLogEl.appendChild(bubble);
  // Smart auto-scroll: only scroll if user is near the bottom
  var distFromBottom = conversationLogEl.scrollHeight - conversationLogEl.scrollTop - conversationLogEl.clientHeight;
  if (distFromBottom < 80) {
    conversationLogEl.scrollTo({
      top: conversationLogEl.scrollHeight,
      behavior: "smooth"
    });
  }
}

function renderLiveBuffer() {
  if (!liveBufferEl) return;
  const text = currentUserLiveText || "Listening for your next sentence...";
  liveBufferEl.textContent = text;
  liveBufferEl.classList.toggle("muted", !currentUserLiveText);
}

function applyMicCaptureState() {
  if (!localStream) return;
  const shouldCaptureMic = micEnabled;
  localStream.getTracks().forEach((track) => {
    track.enabled = shouldCaptureMic;
  });
  if (lastAppliedMicCaptureState !== shouldCaptureMic) {
    lastAppliedMicCaptureState = shouldCaptureMic;
    appendDebugLog(shouldCaptureMic ? "Mic capture active." : "Mic capture paused.");
  }
}

function setRealtimeOutputSuppressed(nextValue, reason) {
  if (suppressRealtimeOutput === nextValue) return;
  suppressRealtimeOutput = nextValue;
  if (remoteAudioEl) remoteAudioEl.muted = nextValue;
  if (nextValue) {
    setSpeakingSource("realtime", false);
    currentAgentLiveText = "";
  }
  appendDebugLog(`Realtime output ${nextValue ? "suppressed" : "resumed"}${reason ? ` (${reason})` : ""}.`);
}

function cancelRealtimeResponse(reason, options = {}) {
  const { ifActiveOnly = false } = options;
  if (!dc || dc.readyState !== "open") return;
  if (ifActiveOnly && !activeRealtimeResponse) return;
  try {
    dc.send(JSON.stringify({ type: "response.cancel" }));
    appendDebugLog(`Sent response.cancel${reason ? ` (${reason})` : ""}.`);
  } catch (error) {
    appendDebugLog(`response.cancel failed: ${error.message}`);
  }
}

function queueRealtimeSpeak(text) {
  const normalized = normalizeText(text);
  if (!normalized) return;
  const lastQueued = pendingRealtimeSpeakQueue[pendingRealtimeSpeakQueue.length - 1];
  if (lastQueued && lastQueued.text === normalized) {
    appendDebugLog("Skipped duplicate queued controlled speak.");
    return;
  }
  pendingRealtimeSpeakQueue.push({
    text: normalized
  });
  processRealtimeSpeakQueue();
}

function clearPendingRealtimeSpeakQueue(reason) {
  const hadQueued = pendingRealtimeSpeakQueue.length > 0;
  pendingRealtimeSpeakQueue.length = 0;
  pendingControlledSpeakIds.clear();
  clearTimeout(speakQueueDrainTimer);
  speakQueueDrainTimer = null;
  if (!hadQueued) return;
  appendDebugLog(`Cleared pending speak queue${reason ? ` (${reason})` : ""}.`);
}

function getRealtimeResponseId(event) {
  return normalizeText(event?.response_id || event?.response?.id || "");
}

function controlledSpeakIdFromEvent(event) {
  return normalizeText(event?.response?.metadata?.controlled_speak_id || "");
}

function isControlledRealtimeEvent(event) {
  const responseId = getRealtimeResponseId(event);
  if (!responseId) return false;
  return activeControlledResponseIds.has(responseId);
}

function processRealtimeSpeakQueue() {
  if (processingSpeakQueue) return;
  processingSpeakQueue = true;
  let attemptedSpeakId = "";
  try {
    if (!dc || dc.readyState !== "open") return;
    if (pendingRealtimeSpeakQueue.length === 0) return;

    if (activeRealtimeResponse) {
      if (Date.now() - activeRealtimeResponseTs > STALE_RESPONSE_MS) {
        activeRealtimeResponse = false;
        activeRealtimeResponseTs = 0;
        appendDebugLog("Recovered from stale active Realtime response state.");
      } else {
        return;
      }
    }

    // For WebRTC MediaStream audio, onpause/onended never fire between responses,
    // so speakingSources.has("realtime") stays true the entire session.
    // Use activeRealtimeResponse (cleared by response.done + drain delay) as primary gate.
    // Keep stale recovery as a safety net for truly stuck states.
    if (speakingSources.has("realtime") && activeRealtimeResponse) {
      if (Date.now() - realtimeSpeakingSince > STALE_SPEAKING_MS) {
        appendDebugLog("Recovered from stale realtime speaking state.");
        setSpeakingSource("realtime", false);
        setTimeout(() => processRealtimeSpeakQueue(), 0);
        return;
      }
      return;
    }

    const item = pendingRealtimeSpeakQueue.shift();
    if (!item || !item.text) {
      appendDebugLog("Skipped malformed queued speak item.");
      return;
    }
    if (suppressRealtimeOutput) {
      setRealtimeOutputSuppressed(false, "forced_speak");
    }

    const speakId = createUuid();
    attemptedSpeakId = speakId;
    pendingControlledSpeakIds.add(speakId);
    activeRealtimeResponse = true;
    activeRealtimeResponseTs = Date.now();

    const controlledInstruction = [
      "CONTROLLED_SPEAK mode.",
      `Speak exactly this sentence and nothing else: ${JSON.stringify(item.text)}.`,
      "Do not add words. Do not paraphrase. Do not apologize. Do not refuse."
    ].join(" ");

    dc.send(
      JSON.stringify({
        type: "response.create",
        response: {
          conversation: "none",
          metadata: {
            controlled_speak_id: speakId
          },
          modalities: ["audio", "text"],
          input: [],
          instructions: controlledInstruction
        }
      })
    );
    appendDebugLog(`Requested controlled speak (${speakId}).`);
  } catch (error) {
    if (attemptedSpeakId) {
      pendingControlledSpeakIds.delete(attemptedSpeakId);
    }
    activeRealtimeResponse = false;
    activeRealtimeResponseTs = 0;
    appendDebugLog(`processRealtimeSpeakQueue error: ${error.message}`);
    console.error("[voice-agent] speak-queue-error", error);
  } finally {
    processingSpeakQueue = false;
  }
}

function setSpeakingSource(source, on) {
  const hadRealtime = speakingSources.has("realtime");
  if (on) speakingSources.add(source);
  else speakingSources.delete(source);

  const hasRealtime = speakingSources.has("realtime");
  if (!hadRealtime && hasRealtime) {
    realtimeSpeakingSince = Date.now();
  } else if (hadRealtime && !hasRealtime) {
    realtimeSpeakingSince = 0;
  }

  const isSpeaking = speakingSources.size > 0;
  assistantCardEl.classList.toggle("agent-speaking", isSpeaking);
  speakingStateEl.classList.toggle("hidden", !isSpeaking);
  if (!hasRealtime) {
    processRealtimeSpeakQueue();
  }
}

function speak(text) {
  if (!text) {
    appendDebugLog("Speak called with empty text - skipped.");
    return;
  }
  const normalized = normalizeText(text);
  if (!normalized) {
    appendDebugLog("Speak called with whitespace-only text - skipped.");
    return;
  }
  if (!dc || dc.readyState !== "open") {
    appendDebugLog(
      `❌ Speak FAILED: data channel not ready (state: ${dc ? dc.readyState : "null"}). Text: "${normalized}"`
    );
    console.warn("[voice-agent] speak-failed", { text: normalized, dcState: dc ? dc.readyState : null });
    return;
  }
  appendDebugLog(`🔊 Queuing speak: "${normalized}"`);
  queueRealtimeSpeak(normalized);
}

function historyPush(role, text) {
  history.push({
    role,
    text,
    ts: new Date().toISOString()
  });
  if (history.length > MAX_HISTORY_LENGTH) history.shift();
}

function createUuid() {
  if (window.crypto && window.crypto.randomUUID) {
    return window.crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function safeJson(value) {
  try {
    return JSON.parse(value);
  } catch (_e) {
    return null;
  }
}

function normalizeText(text) {
  return (text || "").replace(/\s+/g, " ").trim();
}

function traceRealtimeEvent(event) {
  if (!TRACE_REALTIME_EVENTS) return;
  if (!event || !event.type) return;
  const isDeltaEvent = event.type === "response.audio_transcript.delta" || event.type === "response.text.delta";
  if (isDeltaEvent && !TRACE_REALTIME_DELTAS) return;
  const trackedTypes = new Set([
    "response.created",
    "response.done",
    "response.cancelled",
    "response.failed",
    "response.audio_transcript.delta",
    "response.audio_transcript.done",
    "response.text.delta",
    "response.text.done",
    "conversation.item.created",
    "conversation.item.completed",
    "conversation.item.input_audio_transcription.completed",
    "error"
  ]);
  if (!trackedTypes.has(event.type)) return;
  const delta = typeof event.delta === "string" ? event.delta : "";
  const summary = {
    type: event.type,
    response_id: event.response_id || null,
    controlled_speak_id: event?.response?.metadata?.controlled_speak_id || null,
    item_id: event.item_id || event.item?.id || null,
    role: event.item?.role || null,
    delta_len: delta.length || 0,
    active_response: activeRealtimeResponse,
    pending_controlled: pendingControlledSpeakIds.size,
    active_controlled: activeControlledResponseIds.size,
    suppressed: suppressRealtimeOutput
  };
  appendDebugLog(`Realtime event: ${JSON.stringify(summary)}`);
}

function markdownToPlain(text) {
  return normalizeText(
    String(text || "")
      .replace(/\*\*(.*?)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/[_*~]/g, "")
      .replace(/\[(.*?)\]\((https?:\/\/[^)]+)\)/g, "$1")
      .replace(/https?:\/\/\S+/g, "")
      .replace(/\n+/g, " ")
  );
}

function prepareN8nSpokenUpdate(rawSay) {
  const plain = markdownToPlain(String(rawSay || ""));
  if (!plain) {
    return { say: "", historyText: "" };
  }

  // If too long, use first sentence
  if (plain.length > N8N_SPEAK_CHAR_LIMIT) {
    const firstSentence = plain.split(/[.!?]/)[0].trim();
    const truncated = firstSentence || plain.slice(0, N8N_SPEAK_CHAR_LIMIT);
    return { say: truncated + "...", historyText: plain };
  }

  return { say: plain, historyText: plain };
}

function extractTextFromItem(item) {
  if (!item) return "";
  const content = Array.isArray(item.content) ? item.content : [];
  const fragments = [];
  for (const part of content) {
    if (typeof part?.transcript === "string" && part.transcript) fragments.push(part.transcript);
    if (typeof part?.text === "string" && part.text) fragments.push(part.text);
    if (typeof part?.input_text === "string" && part.input_text) fragments.push(part.input_text);
  }
  if (typeof item.transcript === "string" && item.transcript) fragments.push(item.transcript);
  if (typeof item.text === "string" && item.text) fragments.push(item.text);
  return normalizeText(fragments.join(" ").trim());
}

function updateUserLiveBuffer(itemId, deltaText) {
  const key = itemId || "current";
  const prev = userLiveBuffers.get(key) || "";
  userLiveBuffers.set(key, `${prev}${deltaText || ""}`);
  currentUserLiveText = normalizeText(userLiveBuffers.get(key));
  renderLiveBuffer();
}

function clearUserLiveBuffer(itemId) {
  if (itemId && userLiveBuffers.has(itemId)) {
    userLiveBuffers.delete(itemId);
  } else {
    userLiveBuffers.clear();
  }
  currentUserLiveText = "";
  renderLiveBuffer();
}

// Minimal fallback routing when /api/route is unavailable (server is source of truth)
function detectDelegationIntent(text) {
  var t = normalizeText(text).toLowerCase();
  if (!t) return { shouldDelegate: false, reason: null };
  if (/\b(delegate|ask\s+(your\s+)?assistant|n8n\s+agent|hand\s+this\s+off)\b/.test(t)) {
    return { shouldDelegate: true, reason: "trigger_phrase_detected" };
  }
  if (/\b(send|draft|check|schedule|book)\b.*\b(email|calendar|meeting|inbox)\b/.test(t)) {
    return { shouldDelegate: true, reason: "action_request" };
  }
  return { shouldDelegate: false, reason: null };
}

function detectWebSearchIntent(text) {
  var t = normalizeText(text).toLowerCase();
  if (!t) return { shouldSearch: false, reason: null };
  if (/\b(weather|forecast|news|headline|stock|score|exchange rate)\b/.test(t)) {
    return { shouldSearch: true, reason: "web_search_query" };
  }
  return { shouldSearch: false, reason: null };
}

function isStatusCheckIntent(text) {
  const normalized = normalizeText(text).toLowerCase();
  if (!normalized) return false;
  const checks = [
    /\b(status|update|progress)\b/,
    /\b(still waiting|done yet|any news|heard back)\b/,
    /\bwhat did you find\b/,
    /\bwhere are we\b/,
    /\bwhat happened\b/
  ];
  return checks.some((re) => re.test(normalized));
}

function normalizeDelegateStatus(status) {
  return normalizeText(status).toLowerCase().replace(/\s+/g, "_");
}

function looksLikeProgressNarration(text) {
  const normalized = normalizeText(text).toLowerCase();
  if (!normalized) return false;
  const progressPatterns = [
    /\b(checking|looking|searching|working|running|processing|fetching|retrieving|scanning|starting|scheduling|booking|arranging|creating|attempting|trying|saving|confirming)\b/,
    /\b(on it|one moment|please wait|hold on|hang on)\b/,
    /\b(i('| a)?m)\s+on\s+it\b/
  ];
  const completionPatterns = [
    /\b(there (is|are|was|were)|found|deleted|sent|scheduled|created|updated|archived|moved|opened)\b/,
    /\b(done|completed|finished|success|failed|error)\b/,
    /\b^yes\b/,
    /\b^no\b/
  ];
  const looksProgress = progressPatterns.some((re) => re.test(normalized));
  const looksComplete = completionPatterns.some((re) => re.test(normalized));
  return looksProgress && !looksComplete;
}

function isTerminalDelegateCallback(payload) {
  const status = normalizeDelegateStatus(payload?.status);
  const hasStructuredResult = payload && payload.data !== null && payload.data !== undefined;
  const sayText = normalizeText(payload?.say || "");

  // Progress statuses are never terminal
  if (DELEGATE_PROGRESS_STATUSES.has(status)) return false;

  // Explicit terminal statuses
  if (DELEGATE_TERMINAL_STATUSES.has(status)) return true;

  // No status provided - use heuristics
  if (!status) {
    if (!sayText) return false;
    return !looksLikeProgressNarration(sayText) || hasStructuredResult;
  }

  // Unknown status - check if it looks like progress
  return !looksLikeProgressNarration(sayText) || hasStructuredResult;
}

function isLocalAssistantSource(source) {
  if (!source) return false;
  return (
    source === "response.audio_transcript.done" ||
    source === "response.text.done" ||
    source === "conversation.item.created" ||
    source === "conversation.item.completed"
  );
}

function rewriteDelegationMismatch(text) {
  const normalized = normalizeText(text);
  if (!normalized) return normalized;
  const lower = normalized.toLowerCase();
  const refusalLike =
    /\b(can(?:not|'t)|unable|not able|won't|will not|not possible|do(?:es)?\s+not\s+have\s+access|don't\s+have\s+access)\b/.test(
      lower
    ) || /\bi('| a)?m sorry\b/.test(lower);
  const delegableDomain =
    /\b(email|emails|inbox|mail|calendar|meeting|message|messages|sms|outlook|gmail|file|files|folder|folders|drive|workflow|automation|n8n|account|accounts|tool|tools)\b/.test(
      lower
    );
  if (refusalLike && delegableDomain) {
    return "Let me see what I can do.";
  }
  return normalized;
}

async function answerFromLocalModel(query) {
  try {
    setStatus("THINKING", "Thinking...");
    const resp = await fetch("/api/local-answer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: query,
        history
      })
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.error || "Local answer failed.");
    }
    const data = await resp.json();
    const answer = normalizeText(data.answer || "");
    if (!answer) throw new Error("Local answer returned no text.");
    finalizeAgentTurn(answer, `local:${Date.now()}`, "local_model", { allowWhenSuppressed: true });
    speak(answer);
    setStatus("DONE");
  } catch (error) {
    appendDebugLog(`Local answer error: ${error.message}`);
    console.error("[voice-agent] local-answer-error", error);
    setStatus("ERROR");
  }
}

async function routeUserTurn(text, recentUserWindowText, opts = {}) {
  const normalized = normalizeText(text);
  if (!normalized) {
    return { routeKind: "LOCAL", routeReason: "empty", delegateText: "", webQuery: "", routedViaWindow: false };
  }

  if (opts.forceDelegate) {
    return {
      routeKind: "DELEGATE",
      routeReason: opts.delegateReason || "manual_fallback",
      delegateText: normalized,
      webQuery: "",
      routedViaWindow: false
    };
  }

  try {
    const resp = await fetch("/api/route", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: normalized,
        recent_user_window: normalizeText(recentUserWindowText),
        history
      })
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.error || "route API failed.");
    }
    const data = await resp.json();
    const route = normalizeText(data.route || "").toUpperCase();
    const mappedKind = route === "WEB_SEARCH" ? "WEB_SEARCH" : route === "DELEGATE" ? "DELEGATE" : "LOCAL";
    return {
      routeKind: mappedKind,
      routeReason: normalizeText(data.reason || ""),
      delegateText: normalizeText(data.delegate_text || ""),
      webQuery: normalizeText(data.web_query || ""),
      routedViaWindow:
        mappedKind === "DELEGATE" &&
        normalizeText(recentUserWindowText) &&
        normalizeText(data.delegate_text || "") === normalizeText(recentUserWindowText) &&
        normalizeText(data.delegate_text || "") !== normalized
    };
  } catch (error) {
    appendDebugLog(`Route API fallback: ${error.message}`);
    const routeFromCurrent = detectDelegationIntent(normalized);
    const recent = normalizeText(recentUserWindowText);
    const routeFromWindow = recent ? detectDelegationIntent(recent) : routeFromCurrent;
    if (routeFromCurrent.shouldDelegate || routeFromWindow.shouldDelegate) {
      const viaWindow = !routeFromCurrent.shouldDelegate && routeFromWindow.shouldDelegate;
      return {
        routeKind: "DELEGATE",
        routeReason: (routeFromCurrent.shouldDelegate ? routeFromCurrent : routeFromWindow).reason || "action_request",
        delegateText: viaWindow ? recent : normalized,
        webQuery: "",
        routedViaWindow: viaWindow
      };
    }
    const webCurrent = detectWebSearchIntent(normalized);
    const webWindow = recent ? detectWebSearchIntent(recent) : webCurrent;
    if (webCurrent.shouldSearch || webWindow.shouldSearch) {
      return {
        routeKind: "WEB_SEARCH",
        routeReason: (webCurrent.shouldSearch ? webCurrent : webWindow).reason || "web_search_query",
        delegateText: "",
        webQuery: normalized,
        routedViaWindow: false
      };
    }
    return {
      routeKind: "LOCAL",
      routeReason: "fallback_local",
      delegateText: "",
      webQuery: "",
      routedViaWindow: false
    };
  }
}

function looksLikeDelegationPhrase(text) {
  const t = normalizeText(text).toLowerCase();
  if (!t) return false;
  return (
    /^let me see what i can do\.?$/.test(t) ||
    /^i('| a)?ll (look into|check on|handle|take care of) (that|this|it)\.?$/.test(t)
  );
}

async function answerFromWebSearch(query) {
  try {
    // Guard: don't web-search delegation phrases
    if (looksLikeDelegationPhrase(query)) {
      appendDebugLog("Web search blocked: query is a delegation phrase.");
      return;
    }
    setStatus("THINKING", "Checking the web...");
    const resp = await fetch("/api/web-search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, history })
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.error || "Web search failed.");
    }
    const data = await resp.json();
    const answer = normalizeText(data.answer || "");
    if (!answer) {
      throw new Error("Web search returned no answer.");
    }
    finalizeAgentTurn(answer, `web:${Date.now()}`, "web_search", { allowWhenSuppressed: true });
    speak(answer);
    setStatus("DONE");
  } catch (error) {
    appendDebugLog(`Web search error: ${error.message}`);
    console.error("[voice-agent] web-search-error", error);
    setStatus("ERROR");
  }
}

function buildRecentUserWindowText() {
  const now = Date.now();
  const recentUserTurns = [];
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const item = history[i];
    if (item.role !== "user") continue;
    const ts = Date.parse(item.ts || "");
    if (!Number.isFinite(ts)) continue;
    if (now - ts > USER_CONTEXT_WINDOW_MS) break;
    recentUserTurns.push(item.text);
  }
  return normalizeText(recentUserTurns.reverse().join(" "));
}

function shouldSkipDelegationBySignature(signature) {
  const now = Date.now();
  if (lastDelegatedIntent.signature === signature && now - lastDelegatedIntent.ts < DELEGATION_DEDUP_MS) {
    return true;
  }
  lastDelegatedIntent = { signature, ts: now };
  return false;
}

function maybeResuppressRealtimeOutput() {
  if (pendingRealtimeSpeakQueue.length > 0) return;
  if (activeRealtimeResponse) return;
  if (activeControlledResponseIds.size > 0) return;
  if (speakingSources.has("realtime")) return;
  setRealtimeOutputSuppressed(true, "response_idle");
}

function markUserTurnProcessed(turnKey) {
  if (!turnKey) return false;
  if (finalizedUserTurnKeys.has(turnKey)) return true;
  finalizedUserTurnKeys.add(turnKey);
  return false;
}

function hasRecentUserTurn(windowMs = RECENT_TURN_WINDOW_MS) {
  if (!lastUserFinalized.ts) return false;
  return Date.now() - lastUserFinalized.ts <= windowMs;
}

async function finalizeUserTurn(text, opts = {}) {
  const normalized = normalizeText(text);
  if (!normalized) return;
  const now = Date.now();
  if (lastUserFinalized.text === normalized && now - lastUserFinalized.ts < USER_TURN_DEDUP_MS) return;

  const turnKey = opts.turnKey || `${opts.source || "unknown"}:${normalized.toLowerCase()}`;
  if (markUserTurnProcessed(turnKey)) return;
  lastUserFinalized = { text: normalized, ts: now };

  appendConversationTurn("user", normalized);
  historyPush("user", normalized);
  appendDebugLog(`Final transcript: ${normalized}`);
  console.log("[voice-agent] final-user-turn", {
    turnKey,
    source: opts.source || "unknown",
    text: normalized
  });

  if (delegationInFlight) {
    if (isStatusCheckIntent(normalized)) {
      const waitingMessage =
        "I am still waiting for confirmation from the n8n assistant. I will speak the result as soon as it arrives.";
      appendDebugLog("Routing decision: WAITING_STATUS");
      finalizeAgentTurn(waitingMessage, `waiting:${Date.now()}`, "waiting_status", {
        allowWhenSuppressed: true
      });
      speak(waitingMessage);
      setStatus("WAITING");
    } else {
      appendDebugLog("Routing decision: WAITING_IGNORE");
      setStatus("WAITING");
    }
    return;
  }

  const recentWindowText = buildRecentUserWindowText();
  const routed = await routeUserTurn(normalized, recentWindowText, opts);
  const routeKind = routed.routeKind || "LOCAL";
  const routeReason = routed.routeReason || "";
  const delegateText = routed.delegateText || normalized;
  const webQuery = routed.webQuery || normalized;
  const routedViaWindow = Boolean(routed.routedViaWindow);

  appendDebugLog(
    `Routing decision: ${routeKind}${routeReason ? ` (${routeReason})` : ""}${routedViaWindow ? " [merged]" : ""}`
  );
  console.log("[voice-agent] routing", {
    route_kind: routeKind,
    reason: routeReason,
    via_window: routedViaWindow,
    window_text: recentWindowText
  });

  if (routeKind === "WEB_SEARCH") {
    await answerFromWebSearch(webQuery);
    return;
  }

  if (routeKind === "LOCAL") {
    if (normalized.length > 5 && routeReason !== "small_talk") {
      // Prevent incorrect delegation of small talk.
      appendDebugLog("Routing decision override: DELEGATE (LOCAL fallback only).");
      await delegateToN8n(delegateText, routeReason || "local_override");
      return;
    }
    // LOCAL should remain for trivial interactions.
    await answerFromLocalModel(normalized);
    return;
  }

  if (routeKind !== "DELEGATE") {
    if (micEnabled) setStatus("LISTENING");
    return;
  }
  if (delegationInFlight) {
    appendDebugLog("Delegation skipped: another delegation already in flight.");
    return;
  }
  const signature = `${routeReason || "delegate"}:${delegateText.toLowerCase()}`;
  const bypassDedup =
    routeReason === "retry_followup" || routeReason === "retry_request" || routeReason === "delegate_followup";
  if (!bypassDedup && shouldSkipDelegationBySignature(signature)) {
    appendDebugLog("Delegation skipped: duplicate request within 30s window.");
    return;
  }
  if (delegateText !== normalized) {
    if (routeReason === "retry_followup" || routeReason === "retry_request") {
      appendDebugLog(`Delegating retry using previous request: ${delegateText}`);
    } else {
      appendDebugLog(`Delegating merged utterance: ${delegateText}`);
    }
  }
  await delegateToN8n(delegateText, routeReason);
}

function finalizeAgentTurn(text, turnKey, source, options = {}) {
  if (suppressRealtimeOutput && !options.allowWhenSuppressed) {
    appendDebugLog(`Suppressed agent turn (${source || "unknown"}).`);
    return;
  }
  let normalized = normalizeText(text);
  if (isLocalAssistantSource(source) && !hasRecentUserTurn(RECENT_TURN_WINDOW_MS)) {
    appendDebugLog("Skipped local assistant turn without a recent user turn.");
    return;
  }
  if (isLocalAssistantSource(source)) {
    const rewritten = rewriteDelegationMismatch(normalized);
    if (rewritten !== normalized) {
      appendDebugLog("Adjusted local capability response to delegation-aware wording.");
      normalized = rewritten;
    }
  }
  if (!normalized) return;
  const now = Date.now();
  if (lastAgentFinalized.text === normalized && now - lastAgentFinalized.ts < AGENT_DUPLICATE_WINDOW_MS) {
    appendDebugLog(`Skipped duplicate agent turn (${source || "unknown"}).`);
    return;
  }
  const key = turnKey || `${source || "agent"}:${normalized.toLowerCase()}`;
  if (finalizedAgentTurnKeys.has(key)) return;
  finalizedAgentTurnKeys.add(key);
  lastAgentFinalized = { text: normalized, ts: now };

  appendConversationTurn("agent", normalized);
  historyPush("agent", normalizeText(options.historyText || normalized));
  appendDebugLog(`Final agent turn (${source || "unknown"}): ${normalized}`);
  console.log("[voice-agent] final-agent-turn", { key, source, text: normalized });
}

async function startSession() {
  if (sessionStarted) return;
  try {
    startBtn.disabled = true;
    startBtn.textContent = "Connecting...";
    startBtn.classList.add("is-connecting");
    setStatus("CONNECTING");
    appendDebugLog("Starting Realtime session...");

    const tokenResp = await fetch("/api/realtime/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    });
    if (!tokenResp.ok) {
      const err = await tokenResp.json().catch(() => ({}));
      throw new Error(err.error || "Failed to get Realtime token.");
    }
    const tokenData = await tokenResp.json();
    const ephemeralKey = tokenData?.client_secret?.value;
    realtimeSessionId = tokenData?.id || null;
    if (!ephemeralKey) throw new Error("Missing ephemeral key in response.");

    const realtimeModel = normalizeText(tokenData?.model || DEFAULT_REALTIME_MODEL);
    const realtimeVoice = normalizeText(tokenData?.voice || DEFAULT_REALTIME_VOICE);
    const realtimeInstructions = normalizeText(tokenData?.instructions || "");
    const realtimeTranscribeModel = normalizeText(
      tokenData?.input_audio_transcription?.model || DEFAULT_TRANSCRIBE_MODEL
    );
    const realtimeTranscribeLanguage = normalizeText(
      tokenData?.input_audio_transcription?.language || DEFAULT_TRANSCRIBE_LANGUAGE
    );
    const tokenOutputModalities = Array.isArray(tokenData?.output_modalities)
      ? tokenData.output_modalities.filter(Boolean)
      : Array.isArray(tokenData?.modalities)
        ? tokenData.modalities.filter(Boolean)
        : [];
    const realtimeOutputModalities = tokenOutputModalities.length ? tokenOutputModalities : ["audio", "text"];

    sseReconnectAttempts = 0;
    if (sseReconnectTimer) clearTimeout(sseReconnectTimer);
    sseReconnectTimer = null;

    function handleDelegateResult(e) {
      var payload = safeJson(e.data) || {};
      appendDebugLog("SSE callback received: " + JSON.stringify(payload));
      console.log("[voice-agent] callback-event", payload);
      var terminalCallback = isTerminalDelegateCallback(payload);
      appendDebugLog(
        "Callback type: " +
          (terminalCallback ? "TERMINAL" : "PROGRESS") +
          " (status: " +
          (normalizeDelegateStatus(payload.status) || "unknown") +
          ")"
      );

      if (payload.say) {
        var prepared = prepareN8nSpokenUpdate(payload.say);
        appendDebugLog('N8n wants to say: "' + prepared.say + '"');
        finalizeAgentTurn(prepared.say, (payload.job_id || "job") + ":" + (payload.ts || Date.now()), "n8n_callback", {
          allowWhenSuppressed: true,
          historyText: prepared.historyText
        });
        speak(prepared.say);
      }
      if (terminalCallback) {
        appendDebugLog("Delegation complete - resetting to DONE state");
        delegationInFlight = false;
        var status = normalizeDelegateStatus(payload.status);
        setStatus(status === "error" || status === "failed" ? "ERROR" : "DONE");
        if (micEnabled) {
          appendDebugLog("Re-enabling listening after delegation complete");
          setStatus("LISTENING");
        }
      } else {
        appendDebugLog("Delegation in progress - keeping WAITING state");
        delegationInFlight = true;
        setStatus("WAITING");
      }
    }

    function connectSse() {
      sse = new EventSource("/api/events?conversation_id=" + encodeURIComponent(conversationId));
      sse.addEventListener("connected", function () {
        sseReconnectAttempts = 0;
        appendDebugLog("SSE connected.");
      });
      sse.addEventListener("delegate_result", handleDelegateResult);
      sse.addEventListener("shutdown", function () {
        appendDebugLog("Server shutting down - SSE closed.");
        if (sse) sse.close();
        sse = null;
      });
      sse.onerror = function () {
        appendDebugLog("SSE disconnected or error.");
        if (sse) sse.close();
        sse = null;
        if (sseReconnectAttempts < 5 && sessionStarted) {
          var delay = Math.min(1000 * Math.pow(2, sseReconnectAttempts), 16000);
          sseReconnectAttempts++;
          appendDebugLog("SSE reconnecting in " + delay + "ms (attempt " + sseReconnectAttempts + "/5)");
          sseReconnectTimer = setTimeout(connectSse, delay);
        } else if (sseReconnectAttempts >= 5) {
          appendDebugLog("SSE reconnection failed after 5 attempts.");
        }
      };
    }

    connectSse();

    pc = new RTCPeerConnection();
    remoteAudioEl = new Audio();
    remoteAudioEl.autoplay = true;
    remoteAudioEl.muted = suppressRealtimeOutput;
    appendDebugLog(`Realtime output initialized as ${suppressRealtimeOutput ? "suppressed" : "resumed"}.`);
    remoteAudioEl.onplaying = () => {
      if (suppressRealtimeOutput) return;
      setSpeakingSource("realtime", true);
    };
    remoteAudioEl.onpause = () => {
      setSpeakingSource("realtime", false);
    };
    remoteAudioEl.onended = () => {
      setSpeakingSource("realtime", false);
      // Delay re-suppression to handle rapid-fire speaks without cutting off trailing audio
      setTimeout(() => maybeResuppressRealtimeOutput(), 200);
    };

    pc.ontrack = (event) => {
      remoteAudioEl.srcObject = event.streams[0];
    };

    localStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        sampleRate: 48000
      }
    });
    localStream.getTracks().forEach((track) => {
      track.enabled = false;
      pc.addTrack(track, localStream);
    });
    lastAppliedMicCaptureState = false;

    dc = pc.createDataChannel("oai-events");
    dc.onopen = () => {
      appendDebugLog("Realtime data channel open.");
      dc.send(
        JSON.stringify({
          type: "session.update",
          session: {
            model: realtimeModel,
            voice: realtimeVoice,
            modalities: realtimeOutputModalities,
            instructions: realtimeInstructions,
            input_audio_transcription: {
              model: realtimeTranscribeModel,
              language: realtimeTranscribeLanguage
            },
            turn_detection: {
              type: "server_vad",
              threshold: 0.8,
              prefix_padding_ms: 300,
              silence_duration_ms: 1000,
              interrupt_response: true,
              create_response: false
            }
          }
        })
      );
    };
    dc.onmessage = (ev) => {
      try {
        const event = safeJson(ev.data);
        if (!event || !event.type) return;
        handleRealtimeEvent(event);
      } catch (err) {
        console.error("[voice-agent] dc.onmessage error:", err);
        appendDebugLog("DataChannel error: " + err.message);
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    const sdpResp = await fetch(`https://api.openai.com/v1/realtime?model=${encodeURIComponent(realtimeModel)}`, {
      method: "POST",
      body: offer.sdp,
      headers: {
        Authorization: `Bearer ${ephemeralKey}`,
        "OpenAI-Beta": "realtime=v1",
        "Content-Type": "application/sdp"
      },
      signal: AbortSignal.timeout(10000)
    });
    if (!sdpResp.ok) {
      const details = await sdpResp.text();
      throw new Error(`Failed to establish WebRTC session: ${details}`);
    }
    const answerSdp = await sdpResp.text();
    await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });

    pc.oniceconnectionstatechange = function () {
      var state = pc.iceConnectionState;
      appendDebugLog("ICE state: " + state);
      if (state === "failed" || state === "disconnected") {
        appendDebugLog("WebRTC connection lost - stopping session.");
        setStatus("ERROR");
        stopSession();
      }
    };

    micBtn.disabled = false;
    updateSessionButton(true);
    setStatus("PAUSED");
    appendDebugLog("Session started. Tap MIC to begin listening.");
  } catch (error) {
    appendDebugLog(`Start failed: ${error.message}`);
    setStatus("ERROR");
    updateSessionButton(false);
  } finally {
    if (!sessionStarted) {
      startBtn.disabled = false;
    }
  }
}

async function onStartStopClick() {
  if (sessionStarted) {
    stopSession();
    return;
  }
  await startSession();
}

function stopSession() {
  try {
    delegationInFlight = false;
    micEnabled = false;
    updateMicVisual();
    clearPendingRealtimeSpeakQueue("session_stopped");

    activeRealtimeResponse = false;
    activeRealtimeResponseTs = 0;
    pendingControlledSpeakIds.clear();
    activeControlledResponseIds.clear();
    setRealtimeOutputSuppressed(true, "session_stopped");
    setSpeakingSource("realtime", false);
    currentAgentLiveText = "";
    clearUserLiveBuffer();

    if (sseReconnectTimer) clearTimeout(sseReconnectTimer);
    sseReconnectTimer = null;
    sseReconnectAttempts = 0;
    if (sse) {
      sse.close();
      sse = null;
      appendDebugLog("SSE disconnected.");
    }

    if (dc) {
      try {
        dc.close();
      } catch (_e) {
        // ignore close errors during teardown
      }
      dc = null;
    }

    if (pc) {
      pc.oniceconnectionstatechange = null;
      try {
        pc.close();
      } catch (_e) {
        // ignore close errors during teardown
      }
      pc = null;
    }

    if (localStream) {
      localStream.getTracks().forEach((track) => track.stop());
      localStream = null;
    }

    if (remoteAudioEl) {
      remoteAudioEl.onplaying = null;
      remoteAudioEl.onpause = null;
      remoteAudioEl.onended = null;
      try {
        remoteAudioEl.pause();
      } catch (_e) {
        // ignore pause errors during teardown
      }
      remoteAudioEl.srcObject = null;
    }

    realtimeSessionId = null;
    lastAppliedMicCaptureState = null;
    micBtn.disabled = true;

    updateSessionButton(false);
    setStatus("IDLE");
    appendDebugLog("Session stopped.");
  } catch (error) {
    appendDebugLog(`Stop failed: ${error.message}`);
    setStatus("ERROR");
    updateSessionButton(false);
  }
}

function toggleMic() {
  if (!localStream) return;
  micEnabled = !micEnabled;
  updateMicVisual();
  applyMicCaptureState();
  setStatus(micEnabled ? "LISTENING" : "PAUSED");
}

function handleRealtimeEvent(event) {
  traceRealtimeEvent(event);
  switch (event.type) {
    case "response.created": {
      const controlledSpeakId = controlledSpeakIdFromEvent(event);
      const responseId = getRealtimeResponseId(event);
      if (controlledSpeakId && pendingControlledSpeakIds.has(controlledSpeakId)) {
        pendingControlledSpeakIds.delete(controlledSpeakId);
        if (responseId) {
          activeControlledResponseIds.add(responseId);
        }
        activeRealtimeResponse = true;
        activeRealtimeResponseTs = Date.now();
        appendDebugLog(`Observed controlled response.created (${controlledSpeakId}).`);
        return;
      }
      activeRealtimeResponse = true;
      activeRealtimeResponseTs = Date.now();
      setRealtimeOutputSuppressed(true, "blocked_unmanaged_response");
      appendDebugLog("Cancelled unmanaged realtime response.");
      cancelRealtimeResponse("unmanaged_response", { ifActiveOnly: true });
      return;
    }
    case "response.done":
    case "response.cancelled":
    case "response.failed": {
      const responseId = getRealtimeResponseId(event);
      if (responseId) {
        activeControlledResponseIds.delete(responseId);
      }
      activeRealtimeResponse = false;
      activeRealtimeResponseTs = 0;
      // Do NOT call maybeResuppressRealtimeOutput() here - let remoteAudioEl.onended handle it
      // Delay queue processing to let WebRTC audio pipeline drain before next speak
      clearTimeout(speakQueueDrainTimer);
      speakQueueDrainTimer = setTimeout(() => processRealtimeSpeakQueue(), SPEAK_QUEUE_DRAIN_MS);
      return;
    }
    case "conversation.item.input_audio_transcription.delta": {
      updateUserLiveBuffer(event.item_id || event.item?.id, event.delta || "");
      return;
    }
    case "conversation.item.input_audio_transcription.completed": {
      const text = normalizeText(
        event.transcript || event.text || event?.item?.transcript || event?.item?.content?.[0]?.transcript || ""
      );
      clearUserLiveBuffer(event.item_id || event.item?.id);
      finalizeUserTurn(text, {
        turnKey: event.item_id || event.item?.id || null,
        source: "realtime_transcription_completed"
      });
      return;
    }
    case "conversation.item.created":
    case "conversation.item.completed": {
      const item = event.item;
      if (item?.role === "user") {
        const text = extractTextFromItem(item);
        if (text) {
          clearUserLiveBuffer(item.id);
          finalizeUserTurn(text, {
            turnKey: item.id,
            source: event.type
          });
        }
      }
      if (item?.role === "assistant") {
        appendDebugLog("Ignored unmanaged assistant turn.");
        setRealtimeOutputSuppressed(true, "ignored_unmanaged_assistant_turn");
        cancelRealtimeResponse("assistant_item_unmanaged", { ifActiveOnly: true });
      }
      return;
    }
    case "response.audio_transcript.delta":
    case "response.text.delta": {
      if (isControlledRealtimeEvent(event)) {
        const delta = event.delta || "";
        currentAgentLiveText = `${currentAgentLiveText}${delta}`;
      }
      return;
    }
    case "response.audio_transcript.done": {
      if (isControlledRealtimeEvent(event)) {
        currentAgentLiveText = "";
        appendDebugLog(
          "Observed response.audio_transcript.done (controlled speak). Re-suppression will happen after audio playback ends."
        );
        // Do NOT call maybeResuppressRealtimeOutput() here - let remoteAudioEl.onended handle it
        return;
      }
      appendDebugLog("Ignored unmanaged response.audio_transcript.done.");
      setRealtimeOutputSuppressed(true, "ignored_unmanaged_audio_done");
      currentAgentLiveText = "";
      return;
    }
    case "response.text.done": {
      if (isControlledRealtimeEvent(event)) {
        currentAgentLiveText = "";
        appendDebugLog(
          "Observed response.text.done (controlled speak). Re-suppression will happen after audio playback ends."
        );
        // Do NOT call maybeResuppressRealtimeOutput() here - let remoteAudioEl.onended handle it
        return;
      }
      appendDebugLog("Ignored unmanaged response.text.done.");
      setRealtimeOutputSuppressed(true, "ignored_unmanaged_text_done");
      currentAgentLiveText = "";
      return;
    }
    case "error": {
      const err = event.error || {};
      if (err.code === "response_cancel_not_active") {
        appendDebugLog("Realtime notice: cancel requested with no active response.");
        activeControlledResponseIds.clear();
        pendingControlledSpeakIds.clear();
        if (activeRealtimeResponse) {
          activeRealtimeResponse = false;
          activeRealtimeResponseTs = 0;
          processRealtimeSpeakQueue();
        } else {
          maybeResuppressRealtimeOutput();
        }
        return;
      }
      if (err.code === "conversation_already_has_active_response") {
        appendDebugLog("Realtime notice: active response in progress, queued message will retry.");
        activeRealtimeResponse = true;
        activeRealtimeResponseTs = Date.now();
        setTimeout(() => processRealtimeSpeakQueue(), 250);
        return;
      }
      appendDebugLog(`Realtime error: ${JSON.stringify(event.error || event)}`);
      console.error("[voice-agent] realtime-error", event);
      setStatus("ERROR");
      return;
    }
    default:
      return;
  }
}

async function onFallbackSend() {
  if (!fallbackTextEl) return;
  const text = normalizeText(fallbackTextEl.value);
  if (!text) return;

  clearUserLiveBuffer();
  await finalizeUserTurn(text, {
    turnKey: `manual:${Date.now()}`,
    source: "manual_fallback",
    forceDelegate: true,
    delegateReason: "action_request"
  });
  fallbackTextEl.value = "";
}

async function delegateToN8n(text, delegateReason) {
  try {
    delegationInFlight = true;
    setStatus("THINKING");
    const cannedAck = "Let me see what I can do.";
    const recentlySaidAck = lastAgentFinalized.text === cannedAck && Date.now() - lastAgentFinalized.ts < RECENT_AGENT_SAY_DEDUP_MS;
    if (!recentlySaidAck) {
      try {
        speak(cannedAck);
      } catch (error) {
        appendDebugLog(`Delegation speak warning: ${error.message}`);
      }
    } else {
      appendDebugLog("Skipped canned delegate speak (already spoken recently).");
    }

    const normalizedText = normalizeText(text);
    lastDelegateContext.requestText = normalizedText;
    lastDelegateContext.reason = delegateReason || "trigger_phrase_detected";
    lastDelegateContext.ts = Date.now();

    const delegateRequest = {
      conversation_id: conversationId,
      session_id: realtimeSessionId,
      transcript_text: normalizedText,
      delegate_reason: delegateReason || "trigger_phrase_detected",
      history
    };

    appendDebugLog(`Delegation triggered (${delegateRequest.delegate_reason}).`);
    appendDebugLog(`Delegate payload: ${JSON.stringify(delegateRequest)}`);
    console.log("[voice-agent] delegate-request", delegateRequest);

    const resp = await fetch("/api/delegate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(delegateRequest)
    });

    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.error || "Delegate request failed.");
    }

    const ack = await resp.json();
    appendDebugLog(`n8n immediate response: ${JSON.stringify(ack)}`);
    console.log("[voice-agent] delegate-response", ack);

    if (ack.mode === "direct" && ack.say) {
      const prepared = prepareN8nSpokenUpdate(ack.say);
      finalizeAgentTurn(prepared.say, ack.turn_id || `direct:${Date.now()}`, "n8n_direct", {
        historyText: prepared.historyText,
        allowWhenSuppressed: true
      });
      speak(prepared.say);
      setStatus("DONE");
      delegationInFlight = false;
      return;
    }

    if (ack.mode === "accepted") {
      const immediateSpeech = ack.say_now || ack.say_while_waiting || "";
      if (immediateSpeech) {
        const normalizedImmediate = normalizeText(immediateSpeech);
        const recentlySpokenImmediate =
          normalizedImmediate &&
          lastAgentFinalized.text === normalizedImmediate &&
          Date.now() - lastAgentFinalized.ts < RECENT_ACCEPTED_SAY_DEDUP_MS;
        if (!recentlySpokenImmediate) {
          finalizeAgentTurn(immediateSpeech, `${ack.job_id || ack.turn_id || "accepted"}:say`, "n8n_accepted", {
            allowWhenSuppressed: true
          });
          speak(immediateSpeech);
        } else {
          appendDebugLog("Skipped duplicate accepted speak (already spoken recently).");
        }
      }
      setStatus("WAITING");
      return;
    }

    setStatus("WAITING");
  } catch (error) {
    delegationInFlight = false;
    setStatus("ERROR");
    appendDebugLog(`Delegation error: ${error.message}`);
    console.error("[voice-agent] delegation-error", error);
  }
}
