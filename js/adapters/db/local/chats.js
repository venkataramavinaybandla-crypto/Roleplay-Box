// Role: Local CRUD, summary persistence, and cascading delete for user chats.
// Inputs: Character IDs, chat IDs, titles, and summary text with optional message cutoff.
// Output: Chat records scoped to the current user; DbError on not_found.
// Threats: Cross-user chat access, orphaned messages/memories on delete, oversized titles.
// Stack: ../../../errors.js, ./store.js, ./characters.js

import { DbError, ValidationError } from "../../../errors.js";
import { createStore, currentUser, newId, nowIso } from "./store.js";
import characters from "./characters.js";

const chatsStore = createStore("chats", []);
const messagesStore = createStore("messages", []);
const memoriesStore = createStore("memories", []);

function findUserChatIndex(chats, id, userId) {
  const index = chats.findIndex((c) => c.id === id && c.user_id === userId);
  if (index === -1) {
    throw new DbError(`Chat "${id}" not found`, { code: "not_found" });
  }
  return index;
}

export default {
  async list() {
    const userId = currentUser().id;
    return chatsStore
      .read()
      .filter((c) => c.user_id === userId)
      .sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""))
      .map((c) => ({ ...c }));
  },

  async create(characterId) {
    await characters.get(characterId);
    const now = nowIso();
    const chat = {
      id: newId(),
      user_id: currentUser().id,
      character_id: characterId,
      title: "New chat",
      summary: "",
      summary_upto_message_id: null,
      created_at: now,
      updated_at: now,
    };
    const chats = chatsStore.read();
    chats.push(chat);
    chatsStore.write(chats);
    return { ...chat };
  },

  async get(id) {
    const chats = chatsStore.read();
    const index = findUserChatIndex(chats, id, currentUser().id);
    return { ...chats[index] };
  },

  async rename(id, title) {
    if (typeof title !== "string") {
      throw new ValidationError("Chat title must be a string");
    }
    const trimmed = title.trim();
    if (!trimmed || trimmed.length > 120) {
      throw new ValidationError("Chat title must be 1 to 120 characters");
    }
    const chats = chatsStore.read();
    const index = findUserChatIndex(chats, id, currentUser().id);
    chats[index] = {
      ...chats[index],
      title: trimmed,
      updated_at: nowIso(),
    };
    chatsStore.write(chats);
    return { ...chats[index] };
  },

  async setSummary(id, text, uptoMessageId) {
    const chats = chatsStore.read();
    const index = findUserChatIndex(chats, id, currentUser().id);
    const patch = {
      summary: typeof text === "string" ? text : String(text ?? ""),
      updated_at: nowIso(),
    };
    if (uptoMessageId !== undefined) {
      patch.summary_upto_message_id = uptoMessageId;
    }
    chats[index] = { ...chats[index], ...patch };
    chatsStore.write(chats);
    return { ...chats[index] };
  },

  async remove(id) {
    const chats = chatsStore.read();
    const index = findUserChatIndex(chats, id, currentUser().id);
    chats.splice(index, 1);
    chatsStore.write(chats);

    const remainingMessages = messagesStore.read().filter((m) => m.chat_id !== id);
    messagesStore.write(remainingMessages);

    const remainingMemories = memoriesStore.read().filter((m) => m.chat_id !== id);
    memoriesStore.write(remainingMemories);
  },
};
