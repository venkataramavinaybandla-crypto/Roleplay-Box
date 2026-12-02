// Role: Unit tests for SSE stream parsing, UTF-8 chunking, error frames, and abort handling.
// Inputs: Node test runner, assert, parseSSE, extractDelta, and synthetic byte/string streams.
// Output: Pass/fail assertions for all SSE edge cases and stream types.
// Threats: Dropped multi-byte chars, swallowed error events, leaked stream reader locks.
// Stack: node:test, node:assert/strict, ../js/errors.js, ../js/core/sse.js

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { LlmError } from "../js/errors.js";
import { extractDelta, parseSSE } from "../js/core/sse.js";

function streamFromChunks(chunks) {
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(c);
      controller.close();
    },
  });
}

async function collect(gen) {
  const out = [];
  for await (const item of gen) out.push(item);
  return out;
}

describe("P5 sse parser", () => {
  it("extractDelta ignores role-only, empty, and reasoning_content deltas", () => {
    assert.equal(extractDelta({ choices: [{ delta: { role: "assistant" } }] }), "");
    assert.equal(extractDelta({ choices: [{ delta: { content: "" } }] }), "");
    assert.equal(extractDelta({ choices: [{ delta: { reasoning_content: "secret" } }] }), "");
    assert.equal(extractDelta({ choices: [] }), "");
    assert.equal(extractDelta({ choices: [{ delta: { content: "hi" } }] }), "hi");
  });

  it("parses ReadableStream with split lines, split JSON, split UTF-8, CRLF, comments, and [DONE]", async () => {
    const enc = new TextEncoder();
    const full =
      ": keepalive\r\n" +
      'data: {"choices":[{"delta":{"role":"assistant"}}]}\r\n\r\n' +
      'data: {"choices":[{"delta":{"content":"Hello 🌸"}}]}\r\n\r\n' +
      'data:{"choices":[{"delta":{"content":" world"}}]}\r\n\r\n' +
      "data: [DONE]\r\n\r\n" +
      'data: {"choices":[{"delta":{"content":"ignored"}}]}\r\n\r\n';
    const bytes = enc.encode(full);
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 3) {
      chunks.push(bytes.subarray(i, i + 3));
    }
    const deltas = await collect(parseSSE(streamFromChunks(chunks)));
    assert.deepEqual(deltas, ["Hello 🌸", " world"]);
  });

  it("flushes final event without trailing blank line and works with async iterables", async () => {
    async function* strIter() {
      yield 'data: {"choices":[{"delta":{"content":"one"}}]}\n\n';
      yield 'data: {"choices":[{"delta":{"content":"two"}}]}';
    }
    assert.deepEqual(await collect(parseSSE(strIter())), ["one", "two"]);

    const enc = new TextEncoder();
    async function* byteIter() {
      yield enc.encode('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n');
    }
    assert.deepEqual(await collect(parseSSE(byteIter())), ["ok"]);
  });

  it("throws LlmError on error frames and bad_frame on invalid JSON", async () => {
    async function* errStream() {
      yield 'data: {"error":{"message":"rate limit"}}\n\n';
    }
    await assert.rejects(
      () => collect(parseSSE(errStream())),
      (e) => e instanceof LlmError && e.message === "rate limit",
    );

    async function* badJson() {
      yield "data: {not json}\n\n";
    }
    await assert.rejects(
      () => collect(parseSSE(badJson())),
      (e) => e instanceof LlmError && e.code === "bad_frame",
    );
  });

  it("aborts cleanly and releases ReadableStream reader lock", async () => {
    const stream = new ReadableStream({
      pull() {
        return new Promise(() => {});
      },
    });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 15);
    await assert.rejects(
      () => collect(parseSSE(stream, { signal: ac.signal })),
      (e) => e.name === "AbortError",
    );
    assert.equal(stream.locked, false);
  });
});
