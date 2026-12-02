// Role: Unit tests for rolling summary threshold, selection, request building, and cleanup.
// Inputs: Node test runner, assert, and summarizer module functions.
// Output: Pass/fail assertions for threshold edge, transcript capping, and cleanSummary.
// Threats: Off-by-one threshold, wrong uptoMessageId, leaked think blocks or code fences.
// Stack: node:test, node:assert/strict, ../js/core/summarizer.js

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  buildSummaryRequest,
  cleanSummary,
  selectForSummary,
  shouldSummarize,
} from "../js/core/summarizer.js";

describe("P5 summarizer", () => {
  it("shouldSummarize triggers strictly above threshold", () => {
    assert.equal(shouldSummarize({ unsummarizedCount: 6, trigger: 6 }), false);
    assert.equal(shouldSummarize({ unsummarizedCount: 7, trigger: 6 }), true);
  });

  it("selectForSummary splits oldest messages and keeps keepRecent", () => {
    const msgs = [{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }];
    assert.deepEqual(selectForSummary(msgs.slice(0, 2), 2), { toSummarize: [], keep: msgs.slice(0, 2) });
    assert.deepEqual(selectForSummary(msgs, 2), { toSummarize: msgs.slice(0, 2), keep: msgs.slice(2) });
  });

  it("buildSummaryRequest caps transcript oldest-first and returns null on empty", () => {
    assert.equal(buildSummaryRequest({ messages: [] }), null);
    const res = buildSummaryRequest({
      card: { name: "Aria" },
      userName: "Sam",
      previousSummary: "Earlier notes.",
      messages: [
        { id: "m1", role: "user", content: "Hello {{char}}" },
        { id: "m2", role: "assistant", content: "Welcome {{user}}" },
        { id: "m3", role: "user", content: "Z".repeat(200) },
      ],
      maxTranscriptChars: 45,
    });
    assert.equal(res.count, 2);
    assert.equal(res.uptoMessageId, "m2");
    assert.ok(res.request[1].content.includes("Sam: Hello Aria"));
    assert.ok(res.request[1].content.includes("Aria: Welcome Sam"));
  });

  it("cleanSummary strips think blocks, code fences, caps length, and returns null when empty", () => {
    assert.equal(cleanSummary("<think>hidden</think>```\nSummary here.\n```"), "Summary here.");
    assert.equal(cleanSummary("<think>only thinking</think>   "), null);
    assert.equal(cleanSummary("a".repeat(3500)).length, 3000);
  });
});
