// Server-side constants — extracted from server.js to eliminate magic numbers

const CACHE_TTL = 5 * 60 * 1000; // 5 minutes
const CACHE_MAX_SIZE = 100;
const SSE_QUEUE_TTL = 30000; // 30 seconds
const SSE_HEARTBEAT_MS = 20000; // 20 seconds
const SSE_CLEANUP_INTERVAL_MS = 60000; // 60 seconds
const REQUEST_TIMEOUT_MS = 30000; // 30 seconds
const MODEL_PRIMARY_TIMEOUT_MS = 4000; // 4 seconds before trying fallback
const WEB_SEARCH_PRIMARY_TIMEOUT_MS = 12000; // 12 seconds — web search needs more time for tool use
const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

module.exports = {
  CACHE_TTL,
  CACHE_MAX_SIZE,
  SSE_QUEUE_TTL,
  SSE_HEARTBEAT_MS,
  SSE_CLEANUP_INTERVAL_MS,
  REQUEST_TIMEOUT_MS,
  MODEL_PRIMARY_TIMEOUT_MS,
  WEB_SEARCH_PRIMARY_TIMEOUT_MS,
  SESSION_MAX_AGE_MS
};
