const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeText,
  normalizeTextForCache,
  uniqueNonEmpty,
  extractResponsesText,
  parseFirstJsonObject,
  processResponseText,
  cleanWebSearchQuery,
  validateInput
} = require("../../lib/utils");

describe("normalizeText", () => {
  it("trims and collapses whitespace", () => {
    assert.equal(normalizeText("  hello   world  "), "hello world");
  });
  it("returns empty string for null/undefined", () => {
    assert.equal(normalizeText(null), "");
    assert.equal(normalizeText(undefined), "");
  });
});

describe("normalizeTextForCache", () => {
  it("lowercases and normalizes", () => {
    assert.equal(normalizeTextForCache("  Hello   World  "), "hello world");
  });
});

describe("uniqueNonEmpty", () => {
  it("deduplicates and removes empty", () => {
    assert.deepEqual(uniqueNonEmpty(["a", "b", "a", "", null, "b"]), ["a", "b"]);
  });
});

describe("extractResponsesText", () => {
  it("extracts output_text directly", () => {
    assert.equal(extractResponsesText({ output_text: " hello " }), "hello");
  });
  it("extracts from nested output array", () => {
    const data = {
      output: [{ content: [{ text: "part1" }, { text: "part2" }] }]
    };
    assert.equal(extractResponsesText(data), "part1 part2");
  });
  it("returns empty for null input", () => {
    assert.equal(extractResponsesText(null), "");
  });
});

describe("parseFirstJsonObject", () => {
  it("parses clean JSON", () => {
    assert.deepEqual(parseFirstJsonObject('{"route":"LOCAL"}'), { route: "LOCAL" });
  });
  it("extracts JSON from surrounding text", () => {
    const result = parseFirstJsonObject('The answer is {"route":"DELEGATE"} done.');
    assert.deepEqual(result, { route: "DELEGATE" });
  });
  it("returns null for non-JSON", () => {
    assert.equal(parseFirstJsonObject("just text"), null);
  });
});

describe("processResponseText", () => {
  it("extracts and cleans text", () => {
    const result = processResponseText({ output_text: "**Hello** world" });
    assert.equal(result, "Hello world");
  });
  it("returns delegation phrase for JSON-like output", () => {
    const result = processResponseText({ output_text: '{"action":"send"}' });
    assert.equal(result, "Let me see what I can do.");
  });
  it("truncates long text", () => {
    const longText = Array(30).fill("word").join(" ");
    const result = processResponseText({ output_text: longText }, "local");
    const words = result.split(/\s+/);
    assert.ok(words.length <= 25); // 24 words + trailing period
  });
});

describe("cleanWebSearchQuery", () => {
  it("strips filler words from start", () => {
    assert.equal(cleanWebSearchQuery("yeah what's the weather"), "what's the weather");
  });
  it("strips filler words from end", () => {
    assert.equal(cleanWebSearchQuery("weather today ok"), "weather today");
  });
  it("returns empty for empty input", () => {
    assert.equal(cleanWebSearchQuery(""), "");
  });
});

describe("validateInput", () => {
  it("returns null for valid input", () => {
    assert.equal(validateInput({ text: "hello" }, { text: { maxLen: 100, type: "string" } }), null);
  });
  it("returns error for oversized string", () => {
    const result = validateInput({ text: "x".repeat(101) }, { text: { maxLen: 100, type: "string" } });
    assert.ok(result.includes("exceeds max length"));
  });
  it("returns error for oversized array", () => {
    const result = validateInput({ items: [1, 2, 3] }, { items: { maxLen: 2, type: "array" } });
    assert.ok(result.includes("exceeds max length"));
  });
});
