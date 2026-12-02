// Role: Unit tests for promptBuilder macro resolution, section order, and budget shedding.
// Inputs: Node test runner, assert, buildPrompt, buildPromptWithMeta, resolveMacros, estimateTokens.
// Output: Pass/fail assertions for deterministic prompt assembly and ordered shedding.
// Threats: Budget overflows, wrong shed order, lost user message, mutated unknown macros.
// Stack: node:test, node:assert/strict, ../js/core/promptBuilder.js

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  buildPrompt,
  buildPromptWithMeta,
  resolveMacros,
} from "../js/core/promptBuilder.js";

describe("P5 promptBuilder", () => {
  it("resolves {{char}} and {{user}} case-insensitively and leaves unknown macros untouched", () => {
    assert.equal(
      resolveMacros("{{CHAR}} meets {{User}} near {{place}}.", "Aria", "Sam"),
      "Aria meets Sam near {{place}}.",
    );
  });

  it("orders system sections, omits empty sections, and supports string and object memories", () => {
    const msgs = buildPrompt({
      card: { name: "Aria", tagline: "Pilot", persona: "Calm." },
      userName: "Sam",
      summary: "They boarded.",
      memories: ["Has key", { text: "Trusts {{user}}" }],
      recent: [{ role: "user", content: "Hi" }],
      userMessage: "Ready?",
    });

    assert.equal(msgs.length, 3);
    assert.equal(msgs[0].role, "system");
    const sys = msgs[0].content;
    assert.ok(sys.includes("Character: Aria — Pilot"));
    assert.ok(sys.includes("Persona:\nCalm."));
    assert.equal(sys.includes("Scenario:"), false);
    assert.equal(sys.includes("Example dialogue:"), false);
    assert.ok(sys.includes("- Has key\n- Trusts Sam"));
    assert.equal(msgs[msgs.length - 1].content, "Ready?");
  });

  it("sheds in deterministic order under shrinking budgets and keeps user message last", () => {
    const baseArgs = {
      card: {
        name: "Aria",
        persona: "P".repeat(400),
        scenario: "S".repeat(200),
        example_dialogue: "E".repeat(200),
      },
      summary: "M".repeat(200),
      memories: ["mem1", "mem2"],
      recent: [
        { role: "user", content: "first-turn-oldest" },
        { role: "assistant", content: "second-turn" },
      ],
      userMessage: "Hello there!",
    };

    const full = buildPromptWithMeta({ ...baseArgs, tokenBudget: 3000 });
    assert.deepEqual(full.meta.shed, []);

    const tight = buildPromptWithMeta({ ...baseArgs, tokenBudget: 230 });
    assert.ok(tight.meta.shed.indexOf("example_dialogue") < tight.meta.shed.indexOf("memory"));
    assert.ok(tight.meta.shed.indexOf("memory") < tight.meta.shed.indexOf("recent"));
    assert.ok(tight.meta.estimatedTokens <= 230);
    assert.equal(tight.messages[tight.messages.length - 1].content, "Hello there!");

    const ultraTight = buildPromptWithMeta({
      card: { name: "A", persona: "P".repeat(250), scenario: "S".repeat(100) },
      userMessage: "U".repeat(200),
      tokenBudget: 80,
    });
    assert.equal(ultraTight.meta.truncatedUserMessage, true);
    assert.equal(ultraTight.messages[ultraTight.messages.length - 1].role, "user");
  });
});
