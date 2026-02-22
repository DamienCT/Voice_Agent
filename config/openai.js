function normalizedString(value, fallback) {
  const out = String(value || "").trim();
  return out || fallback;
}

function normalizedPositiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value || ""), 10);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  return fallback;
}

function parseCsv(value, fallbackCsv) {
  const source = String(value || fallbackCsv || "");
  const out = source
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  return out.length
    ? out
    : fallbackCsv
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
}

const OPENAI_CONFIG = {
  apiKey: normalizedString(process.env.OPENAI_API_KEY, ""),
  baseUrl: normalizedString(process.env.OPENAI_BASE_URL, "https://api.openai.com/v1"),
  realtime: {
    model: normalizedString(process.env.OPENAI_REALTIME_MODEL, "gpt-realtime"),
    voice: normalizedString(process.env.OPENAI_VOICE, "alloy"),
    transcriptionModel: normalizedString(process.env.OPENAI_TRANSCRIBE_MODEL, "gpt-4o-mini-transcribe"),
    transcriptionLanguage: normalizedString(process.env.OPENAI_TRANSCRIBE_LANGUAGE, "en"),
    outputModalities: parseCsv(process.env.OPENAI_REALTIME_OUTPUT_MODALITIES, "audio,text")
  },
  route: {
    model: normalizedString(process.env.OPENAI_ROUTE_MODEL, "gpt-5.2-codex"),
    fallbackModel: normalizedString(process.env.OPENAI_ROUTE_FALLBACK_MODEL, "gpt-5-mini"),
    maxOutputTokens: normalizedPositiveInt(process.env.OPENAI_ROUTE_MAX_OUTPUT_TOKENS, 1024)
  },
  local: {
    model: normalizedString(process.env.OPENAI_LOCAL_MODEL, "gpt-5.2-codex"),
    fallbackModel: normalizedString(process.env.OPENAI_LOCAL_FALLBACK_MODEL, "gpt-5-mini"),
    maxOutputTokens: normalizedPositiveInt(process.env.OPENAI_LOCAL_MAX_OUTPUT_TOKENS, 1024)
  },
  webSearch: {
    model: normalizedString(process.env.OPENAI_WEB_MODEL, "gpt-5.2-codex"),
    fallbackModel: normalizedString(process.env.OPENAI_WEB_FALLBACK_MODEL, "gpt-5-mini"),
    maxOutputTokens: normalizedPositiveInt(process.env.OPENAI_WEB_MAX_OUTPUT_TOKENS, 1024)
  }
};

function openaiUrl(pathname) {
  const base = OPENAI_CONFIG.baseUrl.replace(/\/+$/, "");
  const path = String(pathname || "").replace(/^\/+/, "");
  return `${base}/${path}`;
}

module.exports = {
  OPENAI_CONFIG,
  openaiUrl
};
