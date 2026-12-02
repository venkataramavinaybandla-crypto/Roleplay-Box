// Role: Unit tests for P3 character card schema, helpers, and seed card integrity.
// Inputs: Node test runner, assert, cardSchema helpers, and SEED_CARDS/ensureSeeds.
// Output: Pass/fail assertions for validation, normalization, macros, and seeding behavior.
// Threats: Uncaught schema regressions, duplicate/invalid seed cards, race conditions in seeding.
// Stack: node:test, node:assert/strict, ../js/core/cardSchema.js, ../js/data/seedCards.js

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  CARD_LIMITS,
  emptyCard,
  normalizeTags,
  validateCard,
  cardInitials,
  avatarHue,
  previewText,
} from "../js/core/cardSchema.js";
import { SEED_CARDS, ensureSeeds } from "../js/data/seedCards.js";

describe("P3 cardSchema and seedCards", () => {
  it("normalizes and validates a valid card", () => {
    const res = validateCard({
      id: "ignored-id",
      owner_id: "ignored-owner",
      created_at: "ignored",
      updated_at: "ignored",
      name: "  Aria Vance  ",
      tagline: "  Sky pirate  ",
      tags: ["Sci Fi", "sci-fi", "Action", "a", "b", "c", "d", "e", "f", "g"],
    });

    assert.equal(res.ok, true);
    assert.equal(res.value.name, "Aria Vance");
    assert.equal(res.value.tagline, "Sky pirate");
    assert.equal(res.value.visibility, "private");
    assert.equal(res.value.tags.length, 8);
    assert.equal(res.value.tags[0], "sci-fi");
    assert.equal("id" in res.value, false);
    assert.equal("owner_id" in res.value, false);
  });

  it("requires name unless partial", () => {
    assert.equal(validateCard({}).ok, false);
    assert.ok(validateCard({}).errors.name);
    assert.equal(validateCard({ tagline: "Updated" }, { partial: true }).ok, true);
  });

  it("rejects over-limit fields, unknown fields, bad visibility, and traversal avatar_path", () => {
    const bad = validateCard({
      name: "x".repeat(CARD_LIMITS.name.max + 1),
      tagline: "x".repeat(CARD_LIMITS.tagline.max + 1),
      persona: "x".repeat(CARD_LIMITS.persona.max + 1),
      scenario: "x".repeat(CARD_LIMITS.scenario.max + 1),
      greeting: "x".repeat(CARD_LIMITS.greeting.max + 1),
      example_dialogue: "x".repeat(CARD_LIMITS.example_dialogue.max + 1),
      voice_id: "x".repeat(CARD_LIMITS.voice_id.max + 1),
      visibility: "unlisted",
      avatar_path: "../secret.png",
      mystery: 123,
    });

    assert.equal(bad.ok, false);
    for (const key of [
      "name",
      "tagline",
      "persona",
      "scenario",
      "greeting",
      "example_dialogue",
      "voice_id",
      "visibility",
      "avatar_path",
    ]) {
      assert.ok(bad.errors[key], `expected error on ${key}`);
    }
    assert.equal(bad.errors.mystery, "unknown_field");
    assert.equal(emptyCard().visibility, "private");
  });

  it("normalizeTags handles comma strings and arrays", () => {
    assert.deepEqual(normalizeTags(" Fantasy, Cozy , fantasy, Sci Fi "), ["fantasy", "cozy", "sci-fi"]);
    assert.deepEqual(normalizeTags(["A B", "a-b", "C"]), ["a-b", "c"]);
  });

  it("computes cardInitials, stable avatarHue, and previewText macros", () => {
    assert.equal(cardInitials("Maren Oakbarrel"), "MO");
    assert.equal(cardInitials("Aria"), "AR");
    assert.equal(cardInitials(""), "?");

    const hue1 = avatarHue("Julian Vance");
    const hue2 = avatarHue("Julian Vance");
    assert.equal(hue1, hue2);
    assert.ok(hue1 >= 0 && hue1 < 360);

    assert.equal(
      previewText("{{char}} greets {{user}} warmly.", "Maren"),
      "Maren greets you warmly.",
    );
  });

  it("all 6 SEED_CARDS pass validateCard with unique names and allowed macros only", () => {
    assert.equal(SEED_CARDS.length, 6);
    const names = new Set();
    for (const card of SEED_CARDS) {
      const res = validateCard(card);
      assert.equal(res.ok, true, JSON.stringify(res.errors));
      assert.equal(card.visibility, "public");
      assert.equal(names.has(card.name), false);
      names.add(card.name);

      const allText = `${card.persona}\n${card.scenario}\n${card.greeting}\n${card.example_dialogue}`;
      const macros = allText.match(/\{\{[^}]+\}\}/g) || [];
      for (const m of macros) {
        assert.ok(m === "{{char}}" || m === "{{user}}", `unexpected macro ${m}`);
      }
    }
  });

  it("ensureSeeds seeds once concurrently, skips non-empty or non-local, and never throws", async () => {
    const created = [];
    const fakeDb = {
      characters: {
        list: async () => [],
        create: async (c) => {
          await new Promise((r) => setTimeout(r, 5));
          created.push(c);
          return c;
        },
      },
    };

    const [a, b] = await Promise.all([
      ensureSeeds(fakeDb, { DB_PROVIDER: "local" }),
      ensureSeeds(fakeDb, { DB_PROVIDER: "local" }),
    ]);
    assert.equal(a, 6);
    assert.equal(b, 6);
    assert.equal(created.length, 6);

    const nonEmptyDb = {
      characters: {
        list: async () => [{ id: "1" }],
        create: async () => {
          throw new Error("should not create");
        },
      },
    };
    assert.equal(await ensureSeeds(nonEmptyDb, { DB_PROVIDER: "local" }), 0);
    assert.equal(await ensureSeeds(fakeDb, { DB_PROVIDER: "supabase" }), 0);

    const failingDb = {
      characters: {
        list: async () => {
          throw new Error("db down");
        },
      },
    };
    assert.equal(await ensureSeeds(failingDb, { DB_PROVIDER: "local" }), 0);
  });
});
