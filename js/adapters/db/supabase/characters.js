// Role: Supabase characters domain adapter with field whitelisting and RLS error mapping.
// Inputs: Scope/query/tags filters, character UUIDs, and card payloads/patches.
// Output: Character rows and arrays; DbError not_found/forbidden and ValidationError on bad input.
// Threats: PostgREST filter injection from user query, mass-assignment, silent RLS empty updates.
// Stack: ../../../errors.js, ./client.js

import { DbError, ValidationError } from "../../../errors.js";
import { getClient, getSession, isUuid, requireUser, toAppError } from "./client.js";

const FIELDS = [
  "name",
  "tagline",
  "avatar_path",
  "persona",
  "scenario",
  "greeting",
  "example_dialogue",
  "tags",
  "visibility",
  "voice_id",
];

function whitelist(source) {
  const out = {};
  for (const field of FIELDS) {
    if (field in source && source[field] !== undefined) {
      out[field] = field === "tags" && Array.isArray(source.tags) ? [...source.tags] : source[field];
    }
  }
  return out;
}

async function checkExists(client, id) {
  const { data } = await client.from("characters").select("id").eq("id", id).maybeSingle();
  return Boolean(data);
}

export default {
  async list({ scope = "all", query = "", tags = [] } = {}) {
    const client = await getClient();
    let qBuilder = client.from("characters").select("*").order("created_at", { ascending: false }).limit(500);

    if (scope === "mine") {
      const session = await getSession();
      if (!session?.user) return [];
      qBuilder = qBuilder.eq("owner_id", session.user.id);
    } else if (scope === "public") {
      qBuilder = qBuilder.eq("visibility", "public");
    } else if (scope !== "all") {
      throw new ValidationError(`Invalid character scope: "${String(scope)}"`);
    }

    if (Array.isArray(tags) && tags.length > 0) {
      qBuilder = qBuilder.overlaps("tags", tags);
    }

    const { data, error } = await qBuilder;
    if (error) throw toAppError(error, "Failed to list characters");

    const q = typeof query === "string" ? query.trim().toLowerCase() : "";
    const rows = Array.isArray(data) ? data : [];
    if (!q) return rows;

    return rows.filter(
      (c) =>
        (c.name || "").toLowerCase().includes(q) ||
        (c.tagline || "").toLowerCase().includes(q),
    );
  },

  async get(id) {
    if (!isUuid(id)) {
      throw new DbError(`Character "${String(id)}" not found`, { code: "not_found" });
    }
    const client = await getClient();
    const { data, error } = await client.from("characters").select("*").eq("id", id).maybeSingle();
    if (error) throw toAppError(error, "Failed to get character");
    if (!data) {
      throw new DbError(`Character "${id}" not found`, { code: "not_found" });
    }
    return data;
  },

  async create(card) {
    if (!card || typeof card !== "object") {
      throw new ValidationError("Character card must be an object");
    }
    await requireUser();
    const payload = whitelist(card);
    if (typeof payload.name !== "string" || payload.name.trim() === "") {
      throw new ValidationError("Character name is required");
    }
    payload.name = payload.name.trim();

    const client = await getClient();
    const { data, error } = await client.from("characters").insert(payload).select().single();
    if (error) throw toAppError(error, "Failed to create character");
    return data;
  },

  async update(id, patch) {
    if (!isUuid(id)) {
      throw new DbError(`Character "${String(id)}" not found`, { code: "not_found" });
    }
    if (!patch || typeof patch !== "object") {
      throw new ValidationError("Update patch must be an object");
    }
    const payload = whitelist(patch);
    if ("name" in payload) {
      if (typeof payload.name !== "string" || payload.name.trim() === "") {
        throw new ValidationError("Character name cannot be empty");
      }
      payload.name = payload.name.trim();
    }
    if (Object.keys(payload).length === 0) {
      return this.get(id);
    }

    const client = await getClient();
    const { data, error } = await client
      .from("characters")
      .update(payload)
      .eq("id", id)
      .select()
      .maybeSingle();
    if (error) throw toAppError(error, "Failed to update character");
    if (!data) {
      if (await checkExists(client, id)) {
        throw new DbError("Not allowed to update this character", { code: "forbidden" });
      }
      throw new DbError(`Character "${id}" not found`, { code: "not_found" });
    }
    return data;
  },

  async remove(id) {
    if (!isUuid(id)) {
      throw new DbError(`Character "${String(id)}" not found`, { code: "not_found" });
    }
    const client = await getClient();
    const { data, error } = await client
      .from("characters")
      .delete()
      .eq("id", id)
      .select("id")
      .maybeSingle();
    if (error) throw toAppError(error, "Failed to remove character");
    if (!data) {
      if (await checkExists(client, id)) {
        throw new DbError("Not allowed to remove this character", { code: "forbidden" });
      }
      throw new DbError(`Character "${id}" not found`, { code: "not_found" });
    }
  },
};
