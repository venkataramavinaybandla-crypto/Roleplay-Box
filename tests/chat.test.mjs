// Role: Unit tests for P6 inline parser, error describer, title helper, and Node-safe imports.
// Inputs: Node test runner, assert, errors, parseInline, describeError, titleFromMessage.
// Output: Pass/fail assertions for formatting, error mapping, titles, and module imports.
// Threats: HTML injection in inline parser, unhandled error types, DOM access at import time.
// Stack: node:test, node:assert/strict, ../js/errors.js, ../js/components/messageBubble.js, ../js/pages/chat.js, ../js/pages/chats.js

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { GatewayDown, LlmError, RateLimited, Unauthorized, ValidationError } from "../js/errors.js";
import { parseInline } from "../js/components/messageBubble.js";
import { describeError, titleFromMessage } from "../js/pages/chat.js";
import "../js/pages/chats.js";

describe("P6 chat UI helpers and imports", () => {
  it("parseInline handles plain, em, strong, unbalanced markers, literal HTML, newlines, and macros", () => {
    const tokens = parseInline("Hello {{user}}, **bold** and *italic* <script>!\nLine 2 *unclosed", {
      charName: "Aria",
      userName: "Sam",
    });
    assert.deepEqual(tokens, [
      { type: "text", value: "Hello Sam, " },
      { type: "strong", value: "bold" },
      { type: "text", value: " and " },
      { type: "em", value: "italic" },
      { type: "text", value: " <script>!" },
      { type: "br" },
      { type: "text", value: "Line 2 *unclosed" },
    ]);
  });

  it("describeError maps every custom error class and unknown errors", () => {
    assert.deepEqual(describeError(new GatewayDown("down")), {
      message: "Can't reach the story engine. Check that it is running.",
      retryable: true,
    });
    assert.deepEqual(describeError(new Unauthorized("401")), {
      message: "Please sign in again.",
      retryable: false,
    });
    assert.deepEqual(describeError(new RateLimited("429")), {
      message: "Slow down a moment, then try again.",
      retryable: true,
    });
    assert.deepEqual(describeError(new LlmError("bad reply")), {
      message: "bad reply",
      retryable: true,
    });
    assert.deepEqual(describeError(new ValidationError("busy", { code: "busy" })), {
      message: "Still replying to your last message.",
      retryable: false,
    });
    assert.equal(describeError(new Error("boom")).retryable, true);
  });

  it("titleFromMessage handles normal, long, multi-line, whitespace-only, and empty text", () => {
    assert.equal(titleFromMessage("Hello there"), "Hello there");
    assert.equal(titleFromMessage("First   line\nSecond line"), "First line");
    assert.equal(titleFromMessage("   \n  "), "New chat");
    assert.equal(titleFromMessage(""), "New chat");
    const long = titleFromMessage("a".repeat(60));
    assert.ok(long.length <= 40);
    assert.ok(long.endsWith("…"));
  });
});
