// Role: Supabase chats domain adapter with RLS error mapping and summary updates.
// Inputs: Character UUIDs, chat UUIDs, titles, and summary text with optional cutoff ID.
// Output: Chat records scoped by RLS; DbError not_found/forbidden and ValidationError on bad input.
// Threats: Cross-user access, oversized titles/summaries, silent zero-row updates.
// Stack: ../../../errors.js, ./client.js

import { DbError, ValidationError } from "../../../errors.js";
import { getClient, isUuid, requireUser, toAppError } from "./client.js";

async function checkExists(client, id) {
  const { data } = await client.from("chats").select("id").eq("id", id).maybeSingle();
  return Boolean(data);
}

export default {
  async list() {
    const client = await getClient();
    const { data, error } = await client.from("chats").select("*").order("updated_at", { ascending: false });
    if (error) throw toAppError(error, "Failed to list chats");
    return Array.isArray(data) ? data : [];
  },

  async create(characterId) {
    if (!isUuid(characterId)) {
      throw new DbError(`Character "${String(characterId)}" not found`, { code: "not_found" });
    }
    await requireUser();
    const client = await getClient();
    const { data, error } = await client
      .from("chats")
      .insert({ character_id: characterId, title: "New chat" })
      .select()
      .single();
    if (error) {
      const mapped = toAppError(error, "Failed to create chat");
      if (mapped.code === "forbidden" || mapped.code === "invalid_reference") {
        throw new DbError(`Character "${characterId}" not found`, { code: "not_found", cause: error });
      }
      throw mapped;
    }
    return data;
  },

  async get(id) {
    if (!isUuid(id)) {
      throw new DbError(`Chat "${String(id)}" not found`, { code: "not_found" });
    }
    const client = await getClient();
    const { data, error } = await client.from("chats").select("*").eq("id", id).maybeSingle();
    if (error) throw toAppError(error, "Failed to get chat");
    if (!data) {
      throw new DbError(`Chat "${id}" not found`, { code: "not_found" });
    }
    return data;
  },

  async rename(id, title) {
    if (!isUuid(id)) {
      throw new DbError(`Chat "${String(id)}" not found`, { code: "not_found" });
    }
    if (typeof title !== "string") {
      throw new ValidationError("Chat title must be a string");
    }
    const trimmed = title.trim();
    if (!trimmed || trimmed.length > 120) {
      throw new ValidationError("Chat title must be 1 to 120 characters");
    }
    const client = await getClient();
    const { data, error } = await client
      .from("chats")
      .update({ title: trimmed })
      .eq("id", id)
      .select()
      .maybeSingle();
    if (error) throw toAppError(error, "Failed to rename chat");
    if (!data) {
      if (await checkExists(client, id)) {
        throw new DbError("Not allowed to rename this chat", { code: "forbidden" });
      }
      throw new DbError(`Chat "${id}" not found`, { code: "not_found" });
    }
    return data;
  },

  async setSummary(id, text, uptoMessageId = null) {
    if (!isUuid(id)) {
      throw new DbError(`Chat "${String(id)}" not found`, { code: "not_found" });
    }
    const summary = String(text ?? "").slice(0, 4000);
    const client = await getClient();
    const { data, error } = await client
      .from("chats")
      .update({ summary, summary_upto_message_id: uptoMessageId })
      .eq("id", id)
      .select()
      .maybeSingle();
    if (error) throw toAppError(error, "Failed to update summary");
    if (!data) {
      if (await checkExists(client, id)) {
        throw new DbError("Not allowed to update this chat", { code: "forbidden" });
      }
      throw new DbError(`Chat "${id}" not found`, { code: "not_found" });
    }
    return data;
  },

  async remove(id) {
    if (!isUuid(id)) {
      throw new DbError(`Chat "${String(id)}" not found`, { code: "not_found" });
    }
    const client = await getClient();
    const { data, error } = await client.from("chats").delete().eq("id", id).select("id").maybeSingle();
    if (error) throw toAppError(error, "Failed to remove chat");
    if (!data) {
      if (await checkExists(client, id)) {
        throw new DbError("Not allowed to remove this chat", { code: "forbidden" });
      }
      throw new DbError(`Chat "${id}" not found`, { code: "not_found" });
    }
  },
};
