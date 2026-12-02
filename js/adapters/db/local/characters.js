// Role: Local CRUD and scoped search for character cards.
// Inputs: Scope/query/tags filters, character IDs, and card payloads or patches.
// Output: Character card objects and lists; DbError on not_found or forbidden.
// Threats: Unauthorized edits/deletes, mass-assignment of protected fields, missing card names.
// Stack: ../../../errors.js, ./store.js

import { DbError, ValidationError } from "../../../errors.js";
import { createStore, currentUser, newId, nowIso } from "./store.js";

const charactersStore = createStore("characters", []);
const ALLOWED_FIELDS = [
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

function pickWhitelisted(source) {
  const out = {};
  for (const field of ALLOWED_FIELDS) {
    if (field in source && source[field] !== undefined) {
      out[field] = field === "tags" && Array.isArray(source.tags) ? [...source.tags] : source[field];
    }
  }
  return out;
}

function canSee(card, userId) {
  return card.visibility === "public" || card.owner_id === userId;
}

export default {
  async list({ scope = "all", query = "", tags = [] } = {}) {
    const userId = currentUser().id;
    const cards = charactersStore.read();

    let filtered = cards.filter((card) => {
      if (scope === "mine") return card.owner_id === userId;
      if (scope === "public") return card.visibility === "public";
      if (scope === "all") return canSee(card, userId);
      throw new ValidationError(`Invalid character scope: "${String(scope)}"`);
    });

    const q = typeof query === "string" ? query.trim().toLowerCase() : "";
    if (q) {
      filtered = filtered.filter(
        (card) =>
          (card.name || "").toLowerCase().includes(q) ||
          (card.tagline || "").toLowerCase().includes(q),
      );
    }

    if (Array.isArray(tags) && tags.length > 0) {
      const wanted = new Set(tags);
      filtered = filtered.filter(
        (card) => Array.isArray(card.tags) && card.tags.some((t) => wanted.has(t)),
      );
    }

    return filtered.map((card) => ({ ...card }));
  },

  async get(id) {
    const userId = currentUser().id;
    const card = charactersStore.read().find((c) => c.id === id);
    if (!card || !canSee(card, userId)) {
      throw new DbError(`Character "${id}" not found`, { code: "not_found" });
    }
    return { ...card };
  },

  async create(card) {
    if (!card || typeof card !== "object") {
      throw new ValidationError("Character card must be an object");
    }
    const clean = pickWhitelisted(card);
    if (typeof clean.name !== "string" || clean.name.trim() === "") {
      throw new ValidationError("Character name is required");
    }
    clean.name = clean.name.trim();
    if (clean.visibility === undefined) {
      clean.visibility = "private";
    } else if (clean.visibility !== "private" && clean.visibility !== "public") {
      throw new ValidationError('Visibility must be "private" or "public"');
    }
    if (!Array.isArray(clean.tags)) {
      clean.tags = [];
    }

    const now = nowIso();
    const created = {
      ...clean,
      id: newId(),
      owner_id: currentUser().id,
      created_at: now,
      updated_at: now,
    };

    const cards = charactersStore.read();
    cards.push(created);
    charactersStore.write(cards);
    return { ...created };
  },

  async update(id, patch) {
    if (!patch || typeof patch !== "object") {
      throw new ValidationError("Update patch must be an object");
    }
    const cards = charactersStore.read();
    const index = cards.findIndex((c) => c.id === id);
    if (index === -1) {
      throw new DbError(`Character "${id}" not found`, { code: "not_found" });
    }
    if (cards[index].owner_id !== currentUser().id) {
      throw new DbError("Not allowed to update this character", { code: "forbidden" });
    }

    const clean = pickWhitelisted(patch);
    if ("name" in clean) {
      if (typeof clean.name !== "string" || clean.name.trim() === "") {
        throw new ValidationError("Character name cannot be empty");
      }
      clean.name = clean.name.trim();
    }
    if ("visibility" in clean && clean.visibility !== "private" && clean.visibility !== "public") {
      throw new ValidationError('Visibility must be "private" or "public"');
    }

    const updated = {
      ...cards[index],
      ...clean,
      updated_at: nowIso(),
    };
    cards[index] = updated;
    charactersStore.write(cards);
    return { ...updated };
  },

  async remove(id) {
    const cards = charactersStore.read();
    const index = cards.findIndex((c) => c.id === id);
    if (index === -1) {
      throw new DbError(`Character "${id}" not found`, { code: "not_found" });
    }
    if (cards[index].owner_id !== currentUser().id) {
      throw new DbError("Not allowed to remove this character", { code: "forbidden" });
    }
    cards.splice(index, 1);
    charactersStore.write(cards);
  },
};
