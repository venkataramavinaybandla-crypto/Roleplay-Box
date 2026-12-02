// Role: Local persistence for per-chat pinned memory notes.
// Inputs: Chat IDs, memory text strings, and memory IDs.
// Output: Memory objects and per-chat memory lists; DbError/ValidationError on failure.
// Threats: Cross-user memory access, oversized memory text, missing chat validation.
// Stack: ../../../errors.js, ./store.js, ./chats.js

import { DbError, ValidationError } from "../../../errors.js";
import { createStore, newId, nowIso } from "./store.js";
import chats from "./chats.js";

const MAX_MEMORY_LEN = 2000;
const memoriesStore = createStore("memories", []);

export default {
  async add(chatId, text) {
    await chats.get(chatId);
    if (typeof text !== "string" || text.trim() === "" || text.length > MAX_MEMORY_LEN) {
      throw new ValidationError(`Memory text must be 1 to ${MAX_MEMORY_LEN} characters`);
    }
    const memory = {
      id: newId(),
      chat_id: chatId,
      text: text.trim(),
      created_at: nowIso(),
    };
    const all = memoriesStore.read();
    all.push(memory);
    memoriesStore.write(all);
    return { ...memory };
  },

  async list(chatId) {
    await chats.get(chatId);
    return memoriesStore
      .read()
      .filter((m) => m.chat_id === chatId)
      .map((m) => ({ ...m }));
  },

  async remove(id) {
    const all = memoriesStore.read();
    const index = all.findIndex((m) => m.id === id);
    if (index === -1) {
      throw new DbError(`Memory "${id}" not found`, { code: "not_found" });
    }
    await chats.get(all[index].chat_id);
    all.splice(index, 1);
    memoriesStore.write(all);
  },
};
