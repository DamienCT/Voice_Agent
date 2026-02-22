// Route classification heuristics extracted from server.js

const { normalizeText } = require("./utils");

function looksLikeStatusCheck(text) {
  const t = normalizeText(text).toLowerCase();
  if (!t) return false;
  return (
    /\b(status|update|progress|done yet|any news|did you manage|what happened|what did you find)\b/.test(t) ||
    /\b(still working|still waiting)\b/.test(t)
  );
}

function looksLikeDelegationPhrase(text) {
  const t = normalizeText(text).toLowerCase();
  if (!t) return false;
  return (
    /^let me see what i can do\.?$/i.test(t) ||
    /^i('| a)?ll (look into|check on|handle|take care of) (that|this|it)\.?$/i.test(t) ||
    /^on it\.?$/i.test(t) ||
    /^one moment\.?$/i.test(t) ||
    /^working on that\.?$/i.test(t) ||
    /^sure,? give me a second\.?$/i.test(t) ||
    /^right away\.?$/i.test(t)
  );
}

function looksLikeWebSearch(text) {
  const t = normalizeText(text).toLowerCase();
  if (!t) return false;
  if (looksLikeDelegationPhrase(t)) return false;
  if (
    /\b(weather|forecast|temperature|humidity|rain|wind|headlines?|news|score|scores|standings|fixtures|exchange rate|fx|stock|crypto|bitcoin|eth)\b/.test(
      t
    )
  ) {
    return true;
  }
  if (/\b(today|tomorrow|right now|latest|current|live|this week)\b/.test(t)) {
    if (/\b(price|rate|weather|news|score|standing|headline|result|update)\b/.test(t)) return true;
  }
  return false;
}

function looksLikeLocalSmallTalk(text) {
  const t = normalizeText(text).toLowerCase();
  if (!t) return false;
  return (
    /^(hi|hello|hey|good morning|good afternoon|good evening)\b/.test(t) ||
    /\bhow (are you|is it going)\b/.test(t) ||
    /\bthank you|thanks\b/.test(t) ||
    /\bwho are you\b/.test(t)
  );
}

function looksLikeIncompleteUtterance(text) {
  const t = normalizeText(text);
  if (!t) return false;
  const lower = t.toLowerCase();
  if (/[.]{3}$/.test(lower)) return true;
  const words = lower.split(/\s+/).filter(Boolean);
  const last = words[words.length - 1] || "";
  if (["a", "an", "the", "to", "for", "with"].includes(last) && words.length <= 8) return true;
  return false;
}

function looksLikeDelegateTask(text) {
  const t = normalizeText(text).toLowerCase();
  if (!t) return false;
  if (
    /\b(email|emails|inbox|mail|calendar|meeting|meetings|appointment|appointments|event|events|message|messages|sms|outlook|gmail|files?|folders?|document|documents|drive|workflow|automation|n8n|booking|itinerary|trip)\b/.test(
      t
    )
  ) {
    return true;
  }
  if (
    /\b(send|draft|write|check|find|look up|look for|search|create|book|schedule|set up|update|delete|remove|organize|archive|open|pull|retrieve|summarize|run|execute|clean|process)\b/.test(
      t
    )
  ) {
    return true;
  }
  return false;
}

function classifyRouteHeuristic({ text, recentText, delegateContext }) {
  const normalized = normalizeText(text);
  const recent = normalizeText(recentText);
  const waitingInput = Boolean(delegateContext?.awaiting_user_input);
  const waitingRetry = Boolean(delegateContext?.awaiting_retry_confirmation);
  const lastRequest = normalizeText(delegateContext?.last_request_text);

  if (waitingRetry && /^(yes|yeah|yep|sure|ok|okay|please)\b/i.test(normalized)) {
    return {
      route: "DELEGATE",
      reason: "retry_followup",
      delegate_text: lastRequest || normalized,
      web_query: ""
    };
  }

  if (waitingInput && normalized && !looksLikeStatusCheck(normalized)) {
    return {
      route: "DELEGATE",
      reason: "delegate_followup",
      delegate_text: normalized,
      web_query: ""
    };
  }

  if (looksLikeIncompleteUtterance(normalized)) {
    return {
      route: "LOCAL",
      reason: "possible_partial_utterance",
      delegate_text: "",
      web_query: ""
    };
  }

  const merged = recent && recent !== normalized ? recent : normalized;
  if (looksLikeWebSearch(merged)) {
    return {
      route: "WEB_SEARCH",
      reason: "web_search_query",
      delegate_text: "",
      web_query: merged || normalized
    };
  }

  if (looksLikeDelegateTask(merged)) {
    return {
      route: "DELEGATE",
      reason: "action_request",
      delegate_text: merged || normalized,
      web_query: ""
    };
  }

  if (looksLikeLocalSmallTalk(normalized)) {
    return {
      route: "LOCAL",
      reason: "small_talk",
      delegate_text: "",
      web_query: ""
    };
  }

  if (/^(can you|could you|please)\b/i.test(normalized)) {
    return {
      route: "DELEGATE",
      reason: "fallback_delegate",
      delegate_text: merged || normalized,
      web_query: ""
    };
  }

  return {
    route: "LOCAL",
    reason: "default_local",
    delegate_text: "",
    web_query: ""
  };
}

function isHighConfidenceHeuristicDecision(heuristic) {
  const reason = normalizeText(heuristic?.reason || "");
  if (!reason) return false;
  return [
    "retry_followup",
    "delegate_followup",
    "action_request",
    "fallback_delegate",
    "web_search_query",
    "small_talk",
    "possible_partial_utterance"
  ].includes(reason);
}

module.exports = {
  looksLikeStatusCheck,
  looksLikeDelegationPhrase,
  looksLikeWebSearch,
  looksLikeLocalSmallTalk,
  looksLikeIncompleteUtterance,
  looksLikeDelegateTask,
  classifyRouteHeuristic,
  isHighConfidenceHeuristicDecision
};
