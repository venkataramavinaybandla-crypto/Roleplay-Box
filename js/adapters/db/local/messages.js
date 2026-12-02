// Role: Local ordered message persistence with pagination and tail truncation.
// Inputs: Chat IDs, message IDs, roles, content strings, and list({ limit, before }) options.
// Output: Ordered message arrays, created/updated message objects; DbError/ValidationError on failure.
// Threats: Out-of-order messages, cross-user access, oversized content, orphaned tail on regenerate.
// Stack: ../../../errors.js, ./store.js, ./chats.js

import { DbError, ValidationError } from "../../../errors.js";
import { createStore, newId, nextSeq, nowIso } from "./store.js";
import chats from "./chats.js";

const MAX_CONTENT_LEN = 20000;
const messagesStore = createStore("messages", []);
const chatsStore = createStore("chats", []);

function validateContent(content) {
  if (typeof content !== "string" || content.length > MAX_CONTENT_LEN) {
    throw new ValidationError(`Message content must be a string of at most ${MAX_CONTENT_LEN} chars`);
  }
}

export default {
  async list(chatId, { limit, before } = {}) {
    await chats.get(chatId);
    let list = messagesStore
      .read()
      .filter((m) => m.chat_id === chatId)
      .sort((a, b) => a.seq - b.seq);

    if (before !== undefined && before !== null) {
      const idx = list.findIndex((m) => m.id === before);
      list = idx === -1 ? [] : list.slice(0, idx);
    }

    if (limit !== undefined && limit !== null) {
      const n = Number(limit);
      list = n > 0 ? list.slice(-n) : [];
    }

    return list.map((m) => ({ ...m }));
  },

  async add(chatId, role, content) {
    await chats.get(chatId);
    if (role !== "user" && role !== "assistant") {
      throw new ValidationError('Message role must be "user" or "assistant"');
    }
    validateContent(content);

    const now = nowIso();
    const message = {
      id: newId(),
      chat_id: chatId,
      role,
      content,
      seq: nextSeq(),
      created_at: now,
    };

    const allMessages = messagesStore.read();
    allMessages.push(message);
    messagesStore.write(allMessages);

    const allChats = chatsStore.read();
    const chatIdx = allChats.findIndex((c) => c.id === chatId);
    if (chatIdx !== -1) {
      allChats[chatIdx] = { ...allChats[chatIdx], updated_at: now };
      chatsStore.write(allChats);
    }

    return { ...message };
  },

  async update(id, content) {
    validateContent(content);
    const allMessages = messagesStore.read();
    const index = allMessages.findIndex((m) => m.id === id);
    if (index === -1) {
      throw new DbError(`Message "${id}" not found`, { code: "not_found" });
    }
    await chats.get(allMessages[index].chat_id);
    allMessages[index] = { ...allMessages[index], content };
    messagesStore.write(allMessages);
    return { ...allMessages[index] };
  },

  async removeFrom(chatId, messageId) {
    await chats.get(chatId);
    const allMessages = messagesStore.read();
    const target = allMessages.find((m) => m.chat_id === chatId && m.id === messageId);
    if (!target) {
      throw new DbError(`Message "${messageId}" not found`, { code: "not_found" });
    }
    const kept = allMessages.filter((m) => !(m.chat_id === chatId && m.seq >= target.seq));
    messagesStore.write(kept);
  },
};
