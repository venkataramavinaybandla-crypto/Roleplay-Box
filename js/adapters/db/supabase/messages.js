// Role: Supabase messages domain adapter with seq-ordered pagination and tail deletion.
// Inputs: Chat UUIDs, message UUIDs, roles, content strings, and { limit, before } options.
// Output: Ascending message arrays, saved/updated rows, and deleted count from removeFrom.
// Threats: Out-of-order pagination, invalid message roles, oversized content, missing cutoff seq.
// Stack: ../../../errors.js, ./client.js

import { DbError, ValidationError } from "../../../errors.js";
import { getClient, isUuid, toAppError } from "./client.js";

const MAX_CONTENT_LEN = 20000;

function validateContent(content) {
  if (typeof content !== "string" || content.trim() === "" || content.length > MAX_CONTENT_LEN) {
    throw new ValidationError(`Message content must be 1 to ${MAX_CONTENT_LEN} characters`);
  }
}

export default {
  async list(chatId, { limit, before } = {}) {
    if (!isUuid(chatId)) {
      throw new DbError(`Chat "${String(chatId)}" not found`, { code: "not_found" });
    }
    const client = await getClient();

    let beforeSeq = null;
    if (before !== undefined && before !== null) {
      if (!isUuid(before)) {
        throw new DbError(`Message "${String(before)}" not found`, { code: "not_found" });
      }
      const { data: refMsg, error: refErr } = await client
        .from("messages")
        .select("seq")
        .eq("id", before)
        .eq("chat_id", chatId)
        .maybeSingle();
      if (refErr) throw toAppError(refErr, "Failed to resolve pagination cursor");
      if (!refMsg) {
        throw new DbError(`Message "${before}" not found`, { code: "not_found" });
      }
      beforeSeq = refMsg.seq;
    }

    const hasLimit = limit !== undefined && limit !== null;
    let q = client.from("messages").select("*").eq("chat_id", chatId);
    if (beforeSeq !== null) {
      q = q.lt("seq", beforeSeq);
    }

    if (hasLimit) {
      q = q.order("seq", { ascending: false }).limit(Number(limit));
    } else {
      q = q.order("seq", { ascending: true }).limit(1000);
    }

    const { data, error } = await q;
    if (error) throw toAppError(error, "Failed to list messages");
    const rows = Array.isArray(data) ? data : [];
    return hasLimit ? [...rows].reverse() : rows;
  },

  async add(chatId, role, content) {
    if (!isUuid(chatId)) {
      throw new DbError(`Chat "${String(chatId)}" not found`, { code: "not_found" });
    }
    if (role !== "user" && role !== "assistant") {
      throw new ValidationError('Message role must be "user" or "assistant"');
    }
    validateContent(content);

    const client = await getClient();
    const { data, error } = await client
      .from("messages")
      .insert({ chat_id: chatId, role, content })
      .select()
      .single();
    if (error) throw toAppError(error, "Failed to add message");
    return data;
  },

  async update(id, content) {
    if (!isUuid(id)) {
      throw new DbError(`Message "${String(id)}" not found`, { code: "not_found" });
    }
    validateContent(content);
    const client = await getClient();
    const { data, error } = await client
      .from("messages")
      .update({ content })
      .eq("id", id)
      .select()
      .maybeSingle();
    if (error) throw toAppError(error, "Failed to update message");
    if (!data) {
      throw new DbError(`Message "${id}" not found`, { code: "not_found" });
    }
    return data;
  },

  async removeFrom(chatId, messageId) {
    if (!isUuid(chatId) || !isUuid(messageId)) {
      throw new DbError(`Message "${String(messageId)}" not found`, { code: "not_found" });
    }
    const client = await getClient();
    const { data: target, error: findErr } = await client
      .from("messages")
      .select("seq")
      .eq("id", messageId)
      .eq("chat_id", chatId)
      .maybeSingle();
    if (findErr) throw toAppError(findErr, "Failed to resolve message");
    if (!target) {
      throw new DbError(`Message "${messageId}" not found`, { code: "not_found" });
    }

    const { data, error } = await client
      .from("messages")
      .delete()
      .eq("chat_id", chatId)
      .gte("seq", target.seq)
      .select("id");
    if (error) throw toAppError(error, "Failed to remove messages");
    return Array.isArray(data) ? data.length : 0;
  },
};
