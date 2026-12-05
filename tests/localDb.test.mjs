// Role: Unit and wiring tests for P1 local DB, local storage, mock LLM, and P0 adapter loaders.
// Inputs: Node test runner, assert, local providers, and P0 getDb/getAdapter loaders.
// Output: Pass/fail test assertions for all P1 contracts, edge cases, and wiring.
// Threats: Shared in-memory store state across tests, leaked auth listeners, missed error codes.
// Stack: node:test, node:assert/strict, ../js/errors.js, ../js/adapters/index.js, ../js/adapters/db/index.js, ../js/adapters/db/local/store.js, ../js/adapters/db/local/auth.js, ../js/adapters/db/local/characters.js, ../js/adapters/db/local/chats.js, ../js/adapters/db/local/messages.js, ../js/adapters/db/local/memories.js, ../js/adapters/storage/local.js, ../js/adapters/llm/mock.js

import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { DbError, LlmError, ValidationError } from "../js/errors.js";
import { getAdapter, resetAdapters } from "../js/adapters/index.js";
import { getDb } from "../js/adapters/db/index.js";
import { createStore, resetMemoryStore } from "../js/adapters/db/local/store.js";
import auth from "../js/adapters/db/local/auth.js";
import characters from "../js/adapters/db/local/characters.js";
import chats from "../js/adapters/db/local/chats.js";
import messages from "../js/adapters/db/local/messages.js";
import memories from "../js/adapters/db/local/memories.js";
import storage from "../js/adapters/storage/local.js";
import mockLlm from "../js/adapters/llm/mock.js";

describe("P1 local providers and mock LLM", () => {
  beforeEach(() => {
    resetMemoryStore();
    resetAdapters();
  });

  it("characters CRUD, scope filtering, ownership, and forbidden paths", async () => {
    await auth.signUp("alice@example.com", "secret123");
    const priv = await characters.create({ name: "Aria", tagline: "Sky pirate", extraField: "ignored" });
    const pub = await characters.create({ name: "Bram", tagline: "Alchemist", visibility: "public", tags: ["fantasy"] });
    assert.equal("extraField" in priv, false);
    assert.equal(priv.visibility, "private");

    await auth.signUp("bob@example.com", "secret123");
    const allForBob = await characters.list({ scope: "all" });
    assert.deepEqual(allForBob.map((c) => c.id), [pub.id]);
    const filtered = await characters.list({ scope: "public", query: "alchem", tags: ["fantasy"] });
    assert.equal(filtered.length, 1);

    await assert.rejects(() => characters.get(priv.id), (e) => e instanceof DbError && e.code === "not_found");
    await assert.rejects(() => characters.update(pub.id, { name: "Hacked" }), (e) => e instanceof DbError && e.code === "forbidden");
    await assert.rejects(() => characters.remove(pub.id), (e) => e instanceof DbError && e.code === "forbidden");

    await auth.signIn("alice@example.com", "secret123");
    const updated = await characters.update(priv.id, { tagline: "Captain" });
    assert.equal(updated.tagline, "Captain");
    const chat = await chats.create(priv.id);
    await characters.remove(priv.id);
    assert.ok(await chats.get(chat.id));
  });

  it("chat creation requires a visible character and remove cascades", async () => {
    await auth.signUp("alice@example.com", "secret123");
    const priv = await characters.create({ name: "Secret", visibility: "private" });
    await auth.signUp("bob@example.com", "secret123");
    await assert.rejects(() => chats.create(priv.id), (e) => e instanceof DbError && e.code === "not_found");

    await auth.signIn("alice@example.com", "secret123");
    const chat = await chats.create(priv.id);
    assert.equal(chat.title, "New chat");
    await chats.rename(chat.id, "  Tavern Scene  ");
    await chats.setSummary(chat.id, "Met at the tavern", "msg-1");
    const loaded = await chats.get(chat.id);
    assert.equal(loaded.title, "Tavern Scene");
    assert.equal(loaded.summary_upto_message_id, "msg-1");

    await messages.add(chat.id, "user", "Hello");
    await memories.add(chat.id, "Alice wears a silver ring");
    await chats.remove(chat.id);

    assert.deepEqual(createStore("messages", []).read(), []);
    assert.deepEqual(createStore("memories", []).read(), []);
  });

  it("messages ordering, limit, before, and removeFrom", async () => {
    const card = await characters.create({ name: "Guide" });
    const chat = await chats.create(card.id);
    const m1 = await messages.add(chat.id, "user", "one");
    const m2 = await messages.add(chat.id, "assistant", "two");
    const m3 = await messages.add(chat.id, "user", "three");
    const m4 = await messages.add(chat.id, "assistant", "four");

    assert.deepEqual((await messages.list(chat.id)).map((m) => m.id), [m1.id, m2.id, m3.id, m4.id]);
    assert.deepEqual((await messages.list(chat.id, { limit: 2 })).map((m) => m.id), [m3.id, m4.id]);
    assert.deepEqual((await messages.list(chat.id, { before: m3.id })).map((m) => m.id), [m1.id, m2.id]);

    await messages.removeFrom(chat.id, m3.id);
    assert.deepEqual((await messages.list(chat.id)).map((m) => m.id), [m1.id, m2.id]);
  });

  it("memories CRUD", async () => {
    const card = await characters.create({ name: "Keeper" });
    const chat = await chats.create(card.id);
    const mem = await memories.add(chat.id, "Remembers the oath");
    assert.equal((await memories.list(chat.id)).length, 1);
    await memories.remove(mem.id);
    assert.equal((await memories.list(chat.id)).length, 0);
  });

  it("auth never stores password and onAuthChange fires and unsubscribes", async () => {
    const events = [];
    const unsub = auth.onAuthChange((u) => events.push(u.email));
    await auth.signUp("user@example.com", "supersecret");
    assert.equal(JSON.stringify(createStore("auth", null).read()).includes("supersecret"), false);
    assert.equal(JSON.stringify(createStore("users", {}).read()).includes("supersecret"), false);
    assert.equal(await auth.getAccessToken(), null);

    unsub();
    await auth.signOut();
    assert.deepEqual(events, ["user@example.com"]);
    assert.equal((await auth.getUser()).id, "local-user");
  });

  it("storage upload, getUrl, remove, size cap, and bad paths", async () => {
    const blob = new Blob(["hello world"], { type: "text/plain" });
    const url = await storage.upload(blob, "avatars/test.txt");
    assert.ok(url.startsWith("data:text/plain;base64,"));
    assert.equal(storage.getUrl("avatars/test.txt"), url);
    await storage.remove("avatars/test.txt");
    assert.equal(storage.getUrl("avatars/test.txt"), "");

    const big = new Blob([new Uint8Array(1024 * 1024 + 1)]);
    await assert.rejects(() => storage.upload(big, "avatars/big.bin"), ValidationError);
    await assert.rejects(() => storage.upload(blob, "../escape.txt"), ValidationError);
    await assert.rejects(() => storage.upload(blob, "bad space.txt"), ValidationError);
  });

  it("mock LLM chunks join to complete(), abort stops, /fail throws LlmError, validates, health", async () => {
    const msgs = [{ role: "user", content: "Tell me about the castle" }];
    let streamed = "";
    for await (const chunk of mockLlm.streamChat({ messages: msgs })) {
      streamed += chunk;
    }
    const completed = await mockLlm.complete({ messages: msgs });
    assert.equal(streamed, completed);
    assert.ok(completed.split(" ").length >= 35);

    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      async () => {
        for await (const _ of mockLlm.streamChat({ messages: msgs, signal: ac.signal })) {
          // no-op
        }
      },
      (e) => e.name === "AbortError",
    );

    await assert.rejects(
      () => mockLlm.complete({ messages: [{ role: "user", content: "/fail" }] }),
      LlmError,
    );
    assert.throws(() => mockLlm.streamChat({ messages: [] }), ValidationError);

    const health = await mockLlm.health();
    assert.deepEqual(health, {
      ok: true,
      models: ["base", "tenglish", "mock"],
      capabilities: { text: true, tts: false, image: false },
    });
  });

  it("real P0 loaders compose local DB domains and resolve mock LLM", async () => {
    const db = await getDb({ provider: "local" });
    for (const domain of ["auth", "characters", "chats", "messages", "memories"]) {
      assert.equal(typeof db[domain], "object");
    }
    const llm = await getAdapter("llm", { config: { LLM_PROVIDER: "mock" } });
    assert.equal(typeof llm.streamChat, "function");
    assert.equal((await llm.health()).ok, true);
  });
});
