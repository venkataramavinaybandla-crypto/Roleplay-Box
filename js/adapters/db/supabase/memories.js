// Role: Supabase memories domain adapter for per-chat pinned notes.
// Inputs: Chat UUIDs, memory text strings, and memory UUIDs.
// Output: Memory rows and ascending lists; DbError/ValidationError on failure.
// Threats: Oversized memory text, non-UUID ids, silent zero-row deletes.
// Stack: ../../../errors.js, ./client.js

import { DbError, ValidationError } from "../../../errors.js";
import { getClient, isUuid, toAppError } from "./client.js";

const MAX_MEMORY_LEN = 2000;

export default {
  async add(chatId, text) {
    if (!isUuid(chatId)) {
      throw new DbError(`Chat "${String(chatId)}" not found`, { code: "not_found" });
    }
    if (typeof text !== "string" || text.trim() === "" || text.length > MAX_MEMORY_LEN) {
      throw new ValidationError(`Memory text must be 1 to ${MAX_MEMORY_LEN} characters`);
    }
    const client = await getClient();
    const { data, error } = await client
      .from("memories")
      .insert({ chat_id: chatId, text: text.trim() })
      .select()
      .single();
    if (error) throw toAppError(error, "Failed to add memory");
    return data;
  },

  async list(chatId) {
    if (!isUuid(chatId)) {
      throw new DbError(`Chat "${String(chatId)}" not found`, { code: "not_found" });
    }
    const client = await getClient();
    const { data, error } = await client
      .from("memories")
      .select("*")
      .eq("chat_id", chatId)
      .order("created_at", { ascending: true });
    if (error) throw toAppError(error, "Failed to list memories");
    return Array.isArray(data) ? data : [];
  },

  async remove(id) {
    if (!isUuid(id)) {
      throw new DbError(`Memory "${String(id)}" not found`, { code: "not_found" });
    }
    const client = await getClient();
    const { data, error } = await client
      .from("memories")
      .delete()
      .eq("id", id)
      .select("id")
      .maybeSingle();
    if (error) throw toAppError(error, "Failed to remove memory");
    if (!data) {
      throw new DbError(`Memory "${id}" not found`, { code: "not_found" });
    }
  },
};
