const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  looksLikeStatusCheck,
  looksLikeDelegationPhrase,
  looksLikeWebSearch,
  looksLikeLocalSmallTalk,
  looksLikeIncompleteUtterance,
  looksLikeDelegateTask,
  classifyRouteHeuristic,
  isHighConfidenceHeuristicDecision
} = require("../../lib/routing");

describe("looksLikeStatusCheck", () => {
  it("detects status queries", () => {
    assert.ok(looksLikeStatusCheck("any news on that?"));
    assert.ok(looksLikeStatusCheck("what's the status"));
  });
  it("rejects non-status text", () => {
    assert.ok(!looksLikeStatusCheck("send an email"));
  });
});

describe("looksLikeDelegationPhrase", () => {
  it("detects delegation phrases", () => {
    assert.ok(looksLikeDelegationPhrase("Let me see what I can do."));
    assert.ok(looksLikeDelegationPhrase("I'll look into that."));
  });
  it("rejects normal text", () => {
    assert.ok(!looksLikeDelegationPhrase("hello there"));
  });
});

describe("looksLikeWebSearch", () => {
  it("detects weather queries", () => {
    assert.ok(looksLikeWebSearch("what's the weather today"));
  });
  it("detects news queries", () => {
    assert.ok(looksLikeWebSearch("latest news headlines"));
  });
  it("rejects delegation phrases", () => {
    assert.ok(!looksLikeWebSearch("Let me see what I can do."));
  });
});

describe("looksLikeLocalSmallTalk", () => {
  it("detects greetings", () => {
    assert.ok(looksLikeLocalSmallTalk("hello"));
    assert.ok(looksLikeLocalSmallTalk("good morning"));
  });
  it("detects thanks", () => {
    assert.ok(looksLikeLocalSmallTalk("thank you"));
  });
});

describe("looksLikeIncompleteUtterance", () => {
  it("detects trailing ellipsis", () => {
    assert.ok(looksLikeIncompleteUtterance("I was thinking..."));
  });
  it("detects dangling articles", () => {
    assert.ok(looksLikeIncompleteUtterance("send the"));
  });
  it("rejects complete sentences", () => {
    assert.ok(!looksLikeIncompleteUtterance("send the email now"));
  });
});

describe("looksLikeDelegateTask", () => {
  it("detects email tasks", () => {
    assert.ok(looksLikeDelegateTask("check my email"));
  });
  it("detects calendar tasks", () => {
    assert.ok(looksLikeDelegateTask("schedule a meeting tomorrow"));
  });
});

describe("classifyRouteHeuristic", () => {
  it("routes web search queries", () => {
    const result = classifyRouteHeuristic({ text: "what's the weather", recentText: "", delegateContext: {} });
    assert.equal(result.route, "WEB_SEARCH");
  });

  it("routes delegation tasks", () => {
    const result = classifyRouteHeuristic({ text: "send an email to John", recentText: "", delegateContext: {} });
    assert.equal(result.route, "DELEGATE");
  });

  it("routes greetings locally", () => {
    const result = classifyRouteHeuristic({ text: "hello", recentText: "", delegateContext: {} });
    assert.equal(result.route, "LOCAL");
  });

  it("defaults to LOCAL", () => {
    const result = classifyRouteHeuristic({ text: "interesting thought", recentText: "", delegateContext: {} });
    assert.equal(result.route, "LOCAL");
  });
});

describe("isHighConfidenceHeuristicDecision", () => {
  it("returns true for known reasons", () => {
    assert.ok(isHighConfidenceHeuristicDecision({ reason: "action_request" }));
    assert.ok(isHighConfidenceHeuristicDecision({ reason: "web_search_query" }));
  });
  it("returns false for default_local", () => {
    assert.ok(!isHighConfidenceHeuristicDecision({ reason: "default_local" }));
  });
});
