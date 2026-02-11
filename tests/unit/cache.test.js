const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { responseCache, getCachedResponse, setCachedResponse } = require("../../lib/cache");

describe("LRU Cache", () => {
  beforeEach(() => {
    responseCache.clear();
  });

  it("stores and retrieves values", () => {
    setCachedResponse("key1", { answer: "hello" });
    const result = getCachedResponse("key1");
    assert.deepEqual(result, { answer: "hello" });
  });

  it("returns null for missing keys", () => {
    assert.equal(getCachedResponse("nonexistent"), null);
  });

  it("evicts oldest entry when over capacity", () => {
    // CACHE_MAX_SIZE is 100, fill it up + 1
    for (let i = 0; i <= 100; i++) {
      setCachedResponse(`key${i}`, { i });
    }
    // key0 should have been evicted
    assert.equal(getCachedResponse("key0"), null);
    // key1 should still exist
    assert.deepEqual(getCachedResponse("key1"), { i: 1 });
  });

  it("LRU access moves entry to end (prevents eviction)", () => {
    // Fill cache to max
    for (let i = 0; i < 100; i++) {
      setCachedResponse(`key${i}`, { i });
    }
    // Access key0 (moves it to end)
    getCachedResponse("key0");
    // Add one more to trigger eviction
    setCachedResponse("overflow", { overflow: true });
    // key0 should survive (was accessed recently)
    assert.deepEqual(getCachedResponse("key0"), { i: 0 });
    // key1 should be evicted (oldest untouched)
    assert.equal(getCachedResponse("key1"), null);
  });
});
