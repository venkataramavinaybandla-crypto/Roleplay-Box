// Role: Integration tests for chatPipeline using local DB, mock LLM, and spy LLMs.
// Inputs: Node test runner, assert, getDb, mock LLM, resetMemoryStore, createChatPipeline.
// Output: Pass/fail assertions for greeting, send, abort, errors, busy lock, regenerate, edit, summary.
// Threats: Unreleased chat locks, lost partial messages, summary corruption, unhandled bg errors.
// Stack: node:test, node:assert/strict, ../js/errors.js, ../js/adapters/db/index.js, ../js/adapters/db/local/store.js, ../js/adapters/llm/mock.js, ../js/core/chatPipeline.js

import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { LlmError, ValidationError } from "../js/errors.js";
import { getDb } from "../js/adapters/db/index.js";
import { resetMemoryStore } from "../js/adapters/db/local/store.js";
import mockLlm from "../js/adapters/llm/mock.js";
import { createChatPipeline, stripThinking } from "../js/core/chatPipeline.js";

const TEST_CONFIG = {
  LLM_MODEL: "base",
  CONTEXT_TOKEN_BUDGET: 3000,
  SUMMARY_TRIGGER_MESSAGES: 4,
  KEEP_RECENT_MESSAGES: 2,
};

async function collectEvents(gen) {
  const events = [];
  for await (const ev of gen) events.push(ev);
  return events;
}

describe("P5 chatPipeline", () => {
  let db;

  beforeEach(async () => {
    resetMemoryStore();
    db = await getDb({ provider: "local" });
  });

  it("stripThinking removes split and unterminated think blocks", () => {
    const f = stripThinking();
    assert.equal(f.push("Hi <thi") + f.push("nk>secret</th") + f.push("ink>!"), "Hi !");
    assert.equal(f.push(" <think>unterminated") + f.flush(), " ");
  });

  it("ensureGreeting inserts once concurrently and skips when empty", async () => {
    const card = await db.characters.create({ name: "Aria", greeting: "Hi {{user}}!" });
    const chat = await db.chats.create(card.id);
    const pipe = createChatPipeline({ db, llm: mockLlm, config: TEST_CONFIG });

    const [a, b] = await Promise.all([pipe.ensureGreeting(chat.id), pipe.ensureGreeting(chat.id)]);
    assert.ok(a || b);
    assert.equal((await db.messages.list(chat.id)).length, 1);

    const silentCard = await db.characters.create({ name: "Mute" });
    const silentChat = await db.chats.create(silentCard.id);
    assert.equal(await pipe.ensureGreeting(silentChat.id), null);
  });

  it("send yields user_saved, delta, done; /fail keeps user message; busy lock releases", async () => {
    const card = await db.characters.create({ name: "Aria", persona: "Brave pilot." });
    const chat = await db.chats.create(card.id);
    await db.memories.add(chat.id, "Carries a compass");

    let capturedMessages = null;
    let failNext = false;
    const spyLlm = {
      ...mockLlm,
      streamChat(args) {
        capturedMessages = args.messages;
        if (failNext) {
          failNext = false;
          return (async function* () {
            throw new LlmError("transient failure");
          })();
        }
        return mockLlm.streamChat(args);
      },
    };
    const pipe = createChatPipeline({ db, llm: spyLlm, config: TEST_CONFIG });

    const events = await collectEvents(pipe.send({ chatId: chat.id, text: "Hello!" }));
    assert.equal(events[0].type, "user_saved");
    assert.ok(events.some((e) => e.type === "delta"));
    assert.equal(events[events.length - 1].type, "done");
    assert.ok(capturedMessages[0].content.includes("Brave pilot."));
    assert.ok(capturedMessages[0].content.includes("Carries a compass"));

    await assert.rejects(
      () => collectEvents(pipe.send({ chatId: chat.id, text: "/fail" })),
      LlmError,
    );
    const afterFail = await db.messages.list(chat.id);
    assert.equal(afterFail[afterFail.length - 1].role, "user");

    failNext = true;
    await assert.rejects(
      () => collectEvents(pipe.send({ chatId: chat.id, text: "Retryable turn" })),
      LlmError,
    );
    const regenEvents = await collectEvents(pipe.regenerate({ chatId: chat.id }));
    assert.equal(regenEvents[regenEvents.length - 1].type, "done");
    await pipe.whenIdle();
  });

  it("abort mid-stream saves partial, error after partial yields interrupted, and concurrent send throws busy", async () => {
    const card = await db.characters.create({ name: "Aria" });
    const chat = await db.chats.create(card.id);
    const pipe = createChatPipeline({ db, llm: mockLlm, config: TEST_CONFIG });

    const ac = new AbortController();
    const abortEvents = [];
    for await (const ev of pipe.send({ chatId: chat.id, text: "/slow hello", signal: ac.signal })) {
      abortEvents.push(ev);
      if (ev.type === "delta") ac.abort();
    }
    assert.equal(abortEvents[abortEvents.length - 1].aborted, true);

    const errAfterPartialLlm = {
      async *streamChat() {
        yield "Partial ";
        throw new LlmError("mid-stream drop");
      },
      complete: mockLlm.complete,
    };
    const errPipe = createChatPipeline({ db, llm: errAfterPartialLlm, config: TEST_CONFIG });
    const intEvents = await collectEvents(errPipe.send({ chatId: chat.id, text: "Test" }));
    const last = intEvents[intEvents.length - 1];
    assert.equal(last.interrupted, true);
    assert.ok(last.error instanceof LlmError);

    const slowPipe = createChatPipeline({ db, llm: mockLlm, config: TEST_CONFIG });
    const gen1 = slowPipe.send({ chatId: chat.id, text: "/slow lock" });
    await gen1.next();
    await assert.rejects(
      () => collectEvents(slowPipe.send({ chatId: chat.id, text: "second" })),
      (e) => e instanceof ValidationError && e.code === "busy",
    );
    await collectEvents(gen1);
    const afterLock = await collectEvents(slowPipe.send({ chatId: chat.id, text: "after" }));
    assert.equal(afterLock[afterLock.length - 1].type, "done");
  });

  it("editAndResend, auto-summary, summary invalidation, and deleted character fallback", async () => {
    const card = await db.characters.create({ name: "Aria" });
    const chat = await db.chats.create(card.id);
    const spyLlm = {
      streamChat: mockLlm.streamChat,
      complete: async () => "Summary of events.",
    };
    const pipe = createChatPipeline({ db, llm: spyLlm, config: TEST_CONFIG });

    await collectEvents(pipe.send({ chatId: chat.id, text: "Turn 1" }));
    await collectEvents(pipe.send({ chatId: chat.id, text: "Turn 2" }));
    await collectEvents(pipe.send({ chatId: chat.id, text: "Turn 3" }));
    await pipe.whenIdle();

    const summarizedChat = await db.chats.get(chat.id);
    assert.equal(summarizedChat.summary, "Summary of events.");
    assert.ok(summarizedChat.summary_upto_message_id);

    const msgs = await db.messages.list(chat.id);
    const firstUser = msgs.find((m) => m.role === "user");
    const editEvents = await collectEvents(
      pipe.editAndResend({ chatId: chat.id, messageId: firstUser.id, text: "Edited turn 1" }),
    );
    assert.equal(editEvents[0].type, "removed");
    assert.equal((await db.chats.get(chat.id)).summary_upto_message_id, null);

    await db.characters.remove(card.id);
    const fallbackEvents = await collectEvents(pipe.send({ chatId: chat.id, text: "Still works" }));
    assert.equal(fallbackEvents[fallbackEvents.length - 1].type, "done");

    const failingCompletePipe = createChatPipeline({
      db,
      llm: {
        streamChat: mockLlm.streamChat,
        complete: async () => {
          throw new Error("summary fail");
        },
      },
      config: { ...TEST_CONFIG, SUMMARY_TRIGGER_MESSAGES: 1, KEEP_RECENT_MESSAGES: 0 },
    });
    await collectEvents(failingCompletePipe.send({ chatId: chat.id, text: "Trigger fail" }));
    await failingCompletePipe.whenIdle();
  });
});
