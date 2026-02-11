// Pure text processing utilities extracted from server.js

function normalizeText(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeTextForCache(text) {
  return String(text || "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

function uniqueNonEmpty(values) {
  return [...new Set(values.map((v) => String(v || "").trim()).filter(Boolean))];
}

function extractResponsesText(data) {
  if (!data || typeof data !== "object") return "";
  if (typeof data.output_text === "string" && data.output_text.trim()) {
    return data.output_text.trim();
  }

  const output = Array.isArray(data.output) ? data.output : [];
  const parts = [];
  for (const item of output) {
    const content = Array.isArray(item?.content) ? item.content : [];
    for (const block of content) {
      if (typeof block?.text === "string" && block.text.trim()) {
        parts.push(block.text.trim());
      }
      if (typeof block?.output_text === "string" && block.output_text.trim()) {
        parts.push(block.output_text.trim());
      }
    }
  }
  return parts.join(" ").trim();
}

function parseFirstJsonObject(raw) {
  const text = normalizeText(raw);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (_e) {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    const candidate = text.slice(start, end + 1);
    try {
      return JSON.parse(candidate);
    } catch (_e2) {
      return null;
    }
  }
}

const REFUSAL_PATTERN =
  /\b(can(?:not|'t)|unable|not able|won't|will not|not possible|don't have access|do not have access|cannot access|can't access)\b/i;
const DELEGABLE_DOMAIN_PATTERN =
  /\b(email|emails|inbox|mail|calendar|meeting|meetings|message|messages|sms|outlook|gmail|file|files|folder|folders|drive|workflow|automation|n8n|account|accounts|tool|tools)\b/i;

function processResponseText(rawData, context = "local") {
  const extracted = extractResponsesText(rawData);
  if (!extracted) return "";

  let text = normalizeText(extracted);
  if (!text) return "";

  if (/^(\{|\[)/.test(text)) {
    return "Let me see what I can do.";
  }

  text = text
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\(\[[^)]+\]\)/g, "")
    .replace(/^#+\s+/gm, "")
    .replace(/^(Here.*?:|.*?answer.*?:|Sure.*?:)/i, "")
    .trim();

  if (context === "web") {
    if (text.includes("##")) {
      text = text.split("##")[0].trim();
    }
    if (text.includes("Hourly Forecast:")) {
      text = text.split("Hourly Forecast:")[0].trim();
    }
  }

  if (context !== "web") {
    const hasRefusal = REFUSAL_PATTERN.test(text) && DELEGABLE_DOMAIN_PATTERN.test(text);
    if (hasRefusal) {
      return "Let me see what I can do.";
    }
  }

  text = text.replace(/\s+/g, " ").trim();
  const words = text.split(/\s+/);
  const maxWords = context === "local" ? 24 : 22;
  if (words.length > maxWords) {
    text = words.slice(0, maxWords).join(" ") + ".";
  }

  return text;
}

function cleanWebSearchQuery(text) {
  const t = normalizeText(text);
  if (!t) return t;
  return t
    .replace(
      /^(yeah|yep|yes|ok|okay|sure|right|so|well|um|uh|hmm|alright|awesome|amazing|great|cool|go on|go ahead)[,.\s]*/gi,
      ""
    )
    .replace(/[,.\s]*(yeah|yep|yes|ok|okay|sure|right|so|well|um|uh|hmm|alright|awesome|amazing|great|cool)$/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function validateInput(body, rules) {
  for (const [field, { maxLen, type }] of Object.entries(rules)) {
    const val = body?.[field];
    if (type === "string" && typeof val === "string" && val.length > maxLen) {
      return `${field} exceeds max length of ${maxLen}`;
    }
    if (type === "array" && Array.isArray(val) && val.length > maxLen) {
      return `${field} exceeds max length of ${maxLen} items`;
    }
  }
  return null;
}

module.exports = {
  normalizeText,
  normalizeTextForCache,
  uniqueNonEmpty,
  extractResponsesText,
  parseFirstJsonObject,
  processResponseText,
  cleanWebSearchQuery,
  validateInput,
  REFUSAL_PATTERN,
  DELEGABLE_DOMAIN_PATTERN
};
