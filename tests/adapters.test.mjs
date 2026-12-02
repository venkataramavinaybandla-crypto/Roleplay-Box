// Role: Unit tests for P0 foundation: adapter resolution, DB composition, slots, and manifest.
// Inputs: Node test runner, assert, and injected fake importers for isolated module testing.
// Output: Pass/fail test assertions for all P0 contracts and error paths.
// Threats: False positives from shared mutable state, unisolated caches, or missing error checks.
// Stack: node:test, node:assert/strict, ../js/config.js, ../js/errors.js, ../js/slots.js, ../js/features/manifest.js, ../js/adapters/index.js, ../js/adapters/db/index.js

import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { config } from "../js/config.js";
import { NotSupported, ValidationError } from "../js/errors.js";
import { SLOT_NAMES, provide, contributions, fill, resetSlots } from "../js/slots.js";
import { loadFeatures } from "../js/features/manifest.js";
import { getAdapter, resetAdapters } from "../js/adapters/index.js";
import { getDb } from "../js/adapters/db/index.js";

function makeFakeImporter(modules) {
  const calls = [];
  async function importer(specifier) {
    calls.push(specifier);
    if (!(specifier in modules)) {
      throw new Error(`Module not found: ${specifier}`);
    }
    return modules[specifier];
  }
  importer.calls = calls;
  return importer;
}

describe("P0 foundation", () => {
  beforeEach(() => {
    resetAdapters();
    resetSlots();
  });

  it("resolves provider from config and caches results", async () => {
    const mockLlm = {
      streamChat: async function* () {},
      complete: async () => "",
      health: async () => ({ ok: true, models: ["base"], capabilities: { text: true, tts: false, image: false } }),
    };
    const importer = makeFakeImporter({
      [`./llm/${config.LLM_PROVIDER}.js`]: { default: mockLlm },
    });

    const first = await getAdapter("llm", { importer });
    const second = await getAdapter("llm", { importer });

    assert.equal(first, mockLlm);
    assert.equal(second, mockLlm);
    assert.equal(importer.calls.length, 1);
  });

  it('returns null when tts or image provider is "none"', async () => {
    const importer = makeFakeImporter({});
    assert.equal(await getAdapter("tts", { importer }), null);
    assert.equal(await getAdapter("image", { importer }), null);
    assert.equal(importer.calls.length, 0);
  });

  it("rejects invalid provider names", async () => {
    const importer = makeFakeImporter({});
    await assert.rejects(
      () => getAdapter("llm", { importer, config: { ...config, LLM_PROVIDER: "../bad" } }),
      ValidationError,
    );
    await assert.rejects(
      () => getDb({ provider: "Invalid_Name", importer }),
      ValidationError,
    );
  });

  it("rejects adapters missing required methods", async () => {
    const importer = makeFakeImporter({
      "./llm/mock.js": { default: { streamChat: async function* () {} } },
    });
    await assert.rejects(() => getAdapter("llm", { importer }), NotSupported);
  });

  it("throws NotSupported when a required db domain is missing", async () => {
    const importer = makeFakeImporter({
      "./local/auth.js": { default: {} },
      "./local/characters.js": { default: {} },
      "./local/chats.js": { default: {} },
      "./local/messages.js": { default: {} },
    });
    await assert.rejects(() => getDb({ provider: "local", importer }), NotSupported);
  });

  it("throws NotSupported when calling an unavailable optional db domain", async () => {
    const importer = makeFakeImporter({
      "./local/auth.js": { default: {} },
      "./local/characters.js": { default: {} },
      "./local/chats.js": { default: {} },
      "./local/messages.js": { default: {} },
      "./local/memories.js": { default: {} },
    });
    const db = await getDb({ provider: "local", importer });
    assert.throws(() => db.jobs.create({}), NotSupported);
    assert.throws(() => db.backendConfig.getGatewayUrl(), NotSupported);
  });

  it("slots reject unknown names and duplicate ids", () => {
    assert.ok(SLOT_NAMES.includes("header.actions"));
    assert.throws(
      () => provide("unknown.slot", { id: "a", render: () => {} }),
      ValidationError,
    );
    provide("header.actions", { id: "dup", render: () => {} });
    assert.throws(
      () => provide("header.actions", { id: "dup", render: () => {} }),
      ValidationError,
    );
  });

  it("slots render contributions in ascending order", () => {
    const rendered = [];
    provide("chat.toolbar", { id: "second", order: 20, render: () => rendered.push("second") });
    provide("chat.toolbar", { id: "first", order: 10, render: () => rendered.push("first") });
    provide("chat.toolbar", { id: "third", order: 30, render: () => rendered.push("third") });

    assert.deepEqual(
      contributions("chat.toolbar").map((c) => c.id),
      ["first", "second", "third"],
    );
    fill("chat.toolbar", {}, {});
    assert.deepEqual(rendered, ["first", "second", "third"]);
  });

  it("manifest isolates a failing feature and loads the good one", async () => {
    const calls = [];
    const importer = makeFakeImporter({
      "./good-feature/index.js": {
        register: ({ slots }) => {
          calls.push("good-feature");
          slots.provide("header.status", { id: "good", render: () => {} });
        },
      },
      "./bad-feature/index.js": {
        register: () => {
          throw new Error("boom");
        },
      },
    });

    const result = await loadFeatures({
      config: { FEATURES: ["bad-feature", "good-feature", "../evil"] },
      slots: { provide },
      adapters: {},
      importer,
    });

    assert.deepEqual(result.loaded, ["good-feature"]);
    assert.equal(result.failed.length, 2);
    assert.equal(result.failed[0].name, "bad-feature");
    assert.equal(result.failed[1].name, "../evil");
    assert.deepEqual(calls, ["good-feature"]);
  });
});
