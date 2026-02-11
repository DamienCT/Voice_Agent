// LRU response cache extracted from server.js

const { CACHE_TTL, CACHE_MAX_SIZE } = require("../config/constants");

const responseCache = new Map();

function getCachedResponse(key) {
  const cached = responseCache.get(key);
  if (!cached) return null;
  if (Date.now() - cached.ts > CACHE_TTL) {
    responseCache.delete(key);
    return null;
  }
  // Move to end so eviction removes the actual least-recently-used
  responseCache.delete(key);
  responseCache.set(key, cached);
  return cached.data;
}

function setCachedResponse(key, data) {
  responseCache.set(key, { data, ts: Date.now() });
  if (responseCache.size > CACHE_MAX_SIZE) {
    const oldest = responseCache.keys().next().value;
    responseCache.delete(oldest);
  }
}

module.exports = {
  responseCache,
  getCachedResponse,
  setCachedResponse
};
