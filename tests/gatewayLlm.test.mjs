// Role: Unit tests for P10 gateway LLM adapter, backendConfig adapters, and health feature.
// Inputs: Node test runner, assert, fake fetch/db/client/timers, and P10 modules.
// Output: Pass/fail assertions for headers, URLs, SSE, fallback, errors, retries, abort, timeouts, and pill.
// Threats: Real network calls, leaked timers/listeners, unverified timeout or retry paths.
// Stack: node:test, node:assert/strict, ../js/errors.js, ../js/adapters/llm/gateway.js, ../js/adapters/db/local/backendConfig.js, ../js/adapters/db/local/store.js, ../js/adapters/db/supabase/backendConfig.js, ../js/adapters/db/supabase/client.js, ../js/features/health/index.js

import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

import {
  GatewayDown,
  LlmError,
  RateLimited,
  Unauthorized,
  ValidationError,
} from "../js/errors.js";
import { createGatewayLlm } from "../js/adapters/llm/gateway.js";
import localBackendConfig from "../js/adapters/db/local/backendConfig.js";
import { resetMemoryStore } from "../js/adapters/db/local/store.js";
import supabaseBackendConfig from "../js/adapters/db/supabase/backendConfig.js";
import { resetClient, setClientForTests } from "../js/adapters/db/supabase/client.js";
import { register as registerHealth } from "../js/features/health/index.js";

function makeStream(chunks) {
  const encoder = new TextEncoder();
  let idx = 0;
  return new ReadableStream({
    pull(controller) {
      if (idx < chunks.length) {
        controller.enqueue(encoder.encode(chunks[idx++]));
      } else {
        controller.close();
      }
    },
  });
}

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  const hdrs = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => hdrs.get(String(k).toLowerCase()) ?? null },
    async json() {
      return body;
    },
    async text() {
      return typeof body === "string" ? body : JSON.stringify(body);
    },
  };
}

function makeFakeDb({ url = "https://gw.ngrok-free.app/", token = "jwt-123" } = {}) {
  return {
    backendConfig: {
      async getGatewayUrl() {
        return typeof url === "function" ? url() : url;
      },
    },
    auth: {
      async getAccessToken() {
        return typeof token === "function" ? token() : token;
      },
    },
  };
}

async function collect(gen) {
  const out = [];
  for await (const c of gen) out.push(c);
  return out;
}

describe("P10 gateway LLM, backendConfig, and health feature", () => {
  beforeEach(() => {
    resetMemoryStore();
    resetClient();
  });

  it("sends ngrok and Bearer headers, strips trailing slash, and rejects missing token", async () => {
    const calls = [];
    const llm = createGatewayLlm({
      config: { LLM_MODEL: "base" },
      getDb: async () => makeFakeDb({ url: "https://abc.ngrok.io/", token: "tok-xyz" }),
      fetchImpl: async (url, opts) => {
        calls.push({ url, opts });
        if (url.endsWith("/health")) {
          return jsonResponse({ ok: true, streaming: true, models: ["base"] });
        }
        return {
          ok: true,
          status: 200,
          body: makeStream([
            'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n',
            "data: [DONE]\n\n",
          ]),
        };
      },
    });

    const chunks = await collect(llm.streamChat({ messages: [{ role: "user", content: "hi" }] }));
    assert.deepEqual(chunks, ["Hi"]);
    assert.equal(calls[0].url, "https://abc.ngrok.io/health");
    assert.equal(calls[0].opts.headers["ngrok-skip-browser-warning"], "1");
    assert.equal(calls[0].opts.headers.Authorization, undefined);
    assert.equal(calls[1].url, "https://abc.ngrok.io/v1/chat/completions");
    assert.equal(calls[1].opts.headers["ngrok-skip-browser-warning"], "1");
    assert.equal(calls[1].opts.headers.Authorization, "Bearer tok-xyz");

    const noTokenLlm = createGatewayLlm({
      config: { LLM_MODEL: "base" },
      getDb: async () => makeFakeDb({ url: "https://abc.ngrok.io", token: "" }),
      fetchImpl: async () => jsonResponse({ ok: true, streaming: true }),
    });
    await assert.rejects(
      () => collect(noTokenLlm.streamChat({ messages: [{ role: "user", content: "hi" }] })),
      Unauthorized,
    );
  });

  it("validates gateway URLs (rejects non-local http, accepts https and localhost/127.0.0.1)", async () => {
    for (const bad of ["http://example.com", "ftp://localhost:8000", "not-a-url", ""]) {
      const llm = createGatewayLlm({
        getDb: async () => makeFakeDb({ url: bad }),
        fetchImpl: async () => {
          throw new Error("should not fetch");
        },
      });
      const h = await llm.health();
      assert.deepEqual(h, { ok: false, reachable: false, reason: "no_gateway" });
      await assert.rejects(
        () => llm.complete({ messages: [{ role: "user", content: "hi" }] }),
        GatewayDown,
      );
    }

    for (const good of ["http://localhost:8000/", "http://127.0.0.1:8000", "https://gw.example.com/"]) {
      let seenUrl = "";
      const llm = createGatewayLlm({
        getDb: async () => makeFakeDb({ url: good }),
        fetchImpl: async (u) => {
          seenUrl = u;
          return jsonResponse({ ok: true, models: ["base"] });
        },
      });
      const h = await llm.health();
      assert.equal(h.ok, true);
      assert.equal(h.reachable, true);
      assert.ok(!seenUrl.includes("//health"));
    }
  });

  it("streams SSE chunks in order and falls back to non-stream when health.streaming is false", async () => {
    let seenPayload = null;
    const llmStream = createGatewayLlm({
      getDb: async () => makeFakeDb(),
      fetchImpl: async (url, opts) => {
        if (url.endsWith("/health")) {
          return jsonResponse({ ok: true, streaming: true, models: ["base"] });
        }
        seenPayload = JSON.parse(opts.body);
        return {
          ok: true,
          status: 200,
          body: makeStream([
            'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"lo!"}}]}\n\n',
            "data: [DONE]\n\n",
          ]),
        };
      },
    });
    assert.deepEqual(
      await collect(llmStream.streamChat({ messages: [{ role: "user", content: "hi" }] })),
      ["Hel", "lo!"],
    );
    assert.equal(seenPayload.stream, true);

    let fallbackPayload = null;
    const llmNoStream = createGatewayLlm({
      getDb: async () => makeFakeDb(),
      fetchImpl: async (url, opts) => {
        if (url.endsWith("/health")) {
          return jsonResponse({ ok: true, streaming: false, models: ["base"] });
        }
        fallbackPayload = JSON.parse(opts.body);
        return jsonResponse({ choices: [{ message: { content: "Single reply" } }] });
      },
    });
    assert.deepEqual(
      await collect(llmNoStream.streamChat({ messages: [{ role: "user", content: "hi" }] })),
      ["Single reply"],
    );
    assert.equal(fallbackPayload.stream, false);
  });

  it("maps every gateway error code and Retry-After to the expected error class", async () => {
    const cases = [
      { status: 401, code: "unauthorized", cls: Unauthorized },
      { status: 429, code: "rate_limited", cls: RateLimited, headers: { "Retry-After": "12" }, match: /12/ },
      { status: 429, code: "busy", cls: ValidationError, errCode: "busy" },
      { status: 503, code: "engine_down", cls: GatewayDown },
      { status: 503, code: "overloaded", cls: GatewayDown },
      { status: 503, code: "auth_unavailable", cls: GatewayDown },
      { status: 400, code: "model_not_loaded", cls: LlmError, errCode: "model_not_loaded" },
      { status: 400, code: "bad_request", cls: LlmError, errCode: "bad_request" },
      { status: 400, code: "blocked", cls: LlmError, errCode: "blocked" },
      { status: 413, code: "too_large", cls: LlmError, errCode: "too_large" },
      { status: 502, code: "upstream_error", cls: LlmError, errCode: "upstream_error" },
      { status: 500, code: "internal", cls: LlmError, errCode: "internal" },
    ];

    for (const c of cases) {
      const llm = createGatewayLlm({
        getDb: async () => makeFakeDb(),
        fetchImpl: async (url) => {
          if (url.endsWith("/health")) return jsonResponse({ ok: true, streaming: true });
          return jsonResponse(
            { error: { code: c.code, message: `msg:${c.code}` } },
            { status: c.status, headers: c.headers || {} },
          );
        },
      });
      await assert.rejects(
        () => collect(llm.streamChat({ messages: [{ role: "user", content: "hi" }] })),
        (err) => {
          assert.ok(err instanceof c.cls, `Expected ${c.cls.name} for ${c.code}, got ${err.name}`);
          if (c.errCode) assert.equal(err.code, c.errCode);
          if (c.match) assert.match(err.message, c.match);
          return true;
        },
      );
    }

    // Tolerate non-JSON 502 body
    const nonJsonLlm = createGatewayLlm({
      getDb: async () => makeFakeDb(),
      fetchImpl: async () => ({
        ok: false,
        status: 502,
        headers: { get: () => null },
        async text() {
          return "<html>Bad Gateway</html>";
        },
      }),
    });
    await assert.rejects(
      () => nonJsonLlm.complete({ messages: [{ role: "user", content: "hi" }] }),
      GatewayDown,
    );
  });

  it("refreshes URL and retries once on network failure only when URL changed, never after data yielded", async () => {
    let currentUrl = "https://old.ngrok.io";
    const postUrls = [];
    const llmChanged = createGatewayLlm({
      getDb: async () => makeFakeDb({ url: () => currentUrl }),
      fetchImpl: async (url) => {
        if (url.endsWith("/health")) return jsonResponse({ ok: true, streaming: false });
        postUrls.push(url);
        if (url.startsWith("https://old.ngrok.io")) {
          currentUrl = "https://new.ngrok.io";
          throw new TypeError("Failed to fetch");
        }
        return jsonResponse({ choices: [{ message: { content: "Recovered" } }] });
      },
    });
    const out = await llmChanged.complete({ messages: [{ role: "user", content: "hi" }] });
    assert.equal(out, "Recovered");
    assert.deepEqual(postUrls, [
      "https://old.ngrok.io/v1/chat/completions",
      "https://new.ngrok.io/v1/chat/completions",
    ]);

    // Same URL -> no retry, throws GatewayDown
    let sameCalls = 0;
    const llmSame = createGatewayLlm({
      getDb: async () => makeFakeDb({ url: "https://same.ngrok.io" }),
      fetchImpl: async () => {
        sameCalls++;
        throw new TypeError("Failed to fetch");
      },
    });
    await assert.rejects(
      () => llmSame.complete({ messages: [{ role: "user", content: "hi" }] }),
      GatewayDown,
    );
    assert.equal(sameCalls, 1);

    // Mid-stream failure after first chunk -> no retry
    let streamCalls = 0;
    const llmMidStream = createGatewayLlm({
      getDb: async () => makeFakeDb({ url: () => currentUrl }),
      fetchImpl: async (url) => {
        if (url.endsWith("/health")) return jsonResponse({ ok: true, streaming: true });
        streamCalls++;
        const encoder = new TextEncoder();
        let sent = false;
        return {
          ok: true,
          status: 200,
          body: new ReadableStream({
            pull(controller) {
              if (!sent) {
                sent = true;
                currentUrl = "https://rotated.ngrok.io";
                controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"First"}}]}\n\n'));
              } else {
                controller.error(new TypeError("Connection reset"));
              }
            },
          }),
        };
      },
    });
    const yielded = [];
    await assert.rejects(async () => {
      for await (const c of llmMidStream.streamChat({ messages: [{ role: "user", content: "hi" }] })) {
        yielded.push(c);
      }
    }, GatewayDown);
    assert.deepEqual(yielded, ["First"]);
    assert.equal(streamCalls, 1);
  });

  it("cancels fetch/reader and rethrows AbortError untouched on caller abort", async () => {
    const controller = new AbortController();
    let readerCancelled = false;
    const llm = createGatewayLlm({
      getDb: async () => makeFakeDb(),
      fetchImpl: async (url, opts) => {
        if (url.endsWith("/health")) return jsonResponse({ ok: true, streaming: true });
        return {
          ok: true,
          status: 200,
          body: new ReadableStream({
            pull() {
              return new Promise((_, reject) => {
                opts.signal.addEventListener("abort", () => {
                  readerCancelled = true;
                  reject(new DOMException("Aborted", "AbortError"));
                });
              });
            },
            cancel() {
              readerCancelled = true;
            },
          }),
        };
      },
    });

    const gen = llm.streamChat({
      messages: [{ role: "user", content: "hi" }],
      signal: controller.signal,
    });
    const pending = gen.next();
    setTimeout(() => controller.abort(), 15);
    await assert.rejects(() => pending, (err) => err?.name === "AbortError");
    assert.equal(readerCancelled, true);
  });

  it("throws GatewayDown timeout on 90s header timeout and 45s idle timeout", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });

    // Header timeout
    const llmHeader = createGatewayLlm({
      getDb: async () => makeFakeDb(),
      fetchImpl: (url, opts) => {
        if (url.endsWith("/health")) return Promise.resolve(jsonResponse({ ok: true, streaming: true }));
        return new Promise((_, reject) => {
          opts.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
        });
      },
    });
    const p1 = llmHeader.streamChat({ messages: [{ role: "user", content: "hi" }] }).next();
    await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(90_000);
    await assert.rejects(() => p1, (err) => err instanceof GatewayDown && err.code === "timeout");

    // Idle timeout between chunks
    const encoder = new TextEncoder();
    const llmIdle = createGatewayLlm({
      getDb: async () => makeFakeDb(),
      fetchImpl: async (url, opts) => {
        if (url.endsWith("/health")) return jsonResponse({ ok: true, streaming: true });
        let sent = false;
        return {
          ok: true,
          status: 200,
          body: new ReadableStream({
            pull(controller) {
              if (!sent) {
                sent = true;
                controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"One"}}]}\n\n'));
              } else {
                return new Promise((_, reject) => {
                  opts.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
                });
              }
            },
          }),
        };
      },
    });
    const gen = llmIdle.streamChat({ messages: [{ role: "user", content: "hi" }] });
    const first = await gen.next();
    assert.equal(first.value, "One");
    const p2 = gen.next();
    await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(45_000);
    await assert.rejects(() => p2, (err) => err instanceof GatewayDown && err.code === "timeout");
  });

  it("health() never throws and caches for 30s; complete() returns text", async () => {
    let time = 1000;
    let healthCalls = 0;
    const llm = createGatewayLlm({
      now: () => time,
      getDb: async () => makeFakeDb(),
      fetchImpl: async (url) => {
        if (url.endsWith("/health")) {
          healthCalls++;
          if (healthCalls === 1) return jsonResponse({ ok: true, models: ["base"], streaming: true });
          throw new Error("network down");
        }
        return jsonResponse({ choices: [{ message: { content: "Done text" } }] });
      },
    });

    const h1 = await llm.health();
    assert.equal(h1.ok, true);
    assert.equal(h1.reachable, true);
    const h2 = await llm.health();
    assert.equal(h2.ok, true);
    assert.equal(healthCalls, 1);

    time += 31_000;
    const h3 = await llm.health();
    assert.deepEqual(h3, { ok: false, reachable: false, reason: "unreachable" });
    assert.equal(healthCalls, 2);

    const text = await llm.complete({ messages: [{ role: "user", content: "hi" }] });
    assert.equal(text, "Done text");
  });

  it("local and supabase backendConfig validate, read, and handle absent/bad URLs", async () => {
    assert.equal(await localBackendConfig.getGatewayUrl(), "");
    await assert.rejects(() => localBackendConfig.setGatewayUrl("http://evil.com"), ValidationError);
    await localBackendConfig.setGatewayUrl("https://my-tunnel.ngrok.io/");
    assert.equal(await localBackendConfig.getGatewayUrl(), "https://my-tunnel.ngrok.io");

    // Supabase present
    setClientForTests({
      from() {
        return {
          select() { return this; },
          eq() { return this; },
          async maybeSingle() { return { data: { value: "https://sb-gw.ngrok.io/" }, error: null }; },
        };
      },
    });
    assert.equal(await supabaseBackendConfig.getGatewayUrl(), "https://sb-gw.ngrok.io");

    // Supabase absent
    setClientForTests({
      from() {
        return {
          select() { return this; },
          eq() { return this; },
          async maybeSingle() { return { data: null, error: null }; },
        };
      },
    });
    assert.equal(await supabaseBackendConfig.getGatewayUrl(), "");

    // Supabase bad URL
    setClientForTests({
      from() {
        return {
          select() { return this; },
          eq() { return this; },
          async maybeSingle() { return { data: { value: "http://insecure.example.com" }, error: null }; },
        };
      },
    });
    assert.equal(await supabaseBackendConfig.getGatewayUrl(), "");
  });

  it("health feature registers one header.status item and is a no-op poll in mock mode", () => {
    const provided = [];
    let intervalCalls = 0;
    const makeFakeNode = (tag) => ({
      tag,
      attrs: {},
      children: [],
      className: "",
      _text: "",
      get textContent() {
        return this._text || this.children.map((c) => c.textContent ?? "").join("");
      },
      set textContent(v) {
        this._text = String(v);
        this.children = [];
      },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      appendChild(c) { this.children.push(c); return c; },
      addEventListener() {},
      removeEventListener() {},
    });
    const fakeDoc = {
      visibilityState: "visible",
      head: makeFakeNode("head"),
      querySelector() { return null; },
      createElement(tag) { return makeFakeNode(tag); },
      createTextNode(t) { return { textContent: t }; },
      addEventListener() {},
      removeEventListener() {},
    };
    const prevDoc = globalThis.document;
    globalThis.document = fakeDoc;
    try {
      const unsub = registerHealth(
        {
          slots: { provide: (slot, item) => provided.push({ slot, item }) },
          config: { LLM_PROVIDER: "mock", LLM_MODEL: "base" },
          adapters: { getAdapter: async () => { throw new Error("should not call"); } },
        },
        { doc: fakeDoc, setIntervalFn: () => { intervalCalls++; return 1; }, clearIntervalFn: () => {} },
      );

      assert.equal(provided.length, 1);
      assert.equal(provided[0].slot, "header.status");
      assert.equal(provided[0].item.id, "health");
      const rendered = provided[0].item.render(makeFakeNode("div"));
      const btn = rendered.children[0];
      const label = btn.children[1];
      assert.equal(label.textContent, "Demo mode");
      assert.equal(intervalCalls, 0);
      unsub();
    } finally {
      globalThis.document = prevDoc;
    }
  });
});
