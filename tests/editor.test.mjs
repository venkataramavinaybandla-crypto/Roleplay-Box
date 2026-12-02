// Role: Unit tests for P4 editor pure helpers and Node-safe page module imports.
// Inputs: Node test runner, assert, editor helpers, cardSchema validator, and library module.
// Output: Pass/fail assertions for formToCard, diffCard, validateAvatarFile, avatarPathFor, imports.
// Threats: Browser global leakage at import time, unsafe avatar paths, broken diff detection.
// Stack: node:test, node:assert/strict, ../js/core/cardSchema.js, ../js/pages/editor.js, ../js/pages/library.js

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { validateCard } from "../js/core/cardSchema.js";
import {
  avatarPathFor,
  diffCard,
  formToCard,
  validateAvatarFile,
} from "../js/pages/editor.js";
import "../js/pages/library.js";

describe("P4 editor helpers and imports", () => {
  it("formToCard trims strings, normalizes tags, and defaults visibility to private", () => {
    const card = formToCard({
      name: "  Lyra  ",
      tagline: "  Starfarer  ",
      tags: "Sci Fi, cozy, sci-fi",
      visibility: "",
    });
    assert.equal(card.name, "Lyra");
    assert.equal(card.tagline, "Starfarer");
    assert.deepEqual(card.tags, ["sci-fi", "cozy"]);
    assert.equal(card.visibility, "private");
  });

  it("diffCard returns only changed fields and {} when equal", () => {
    const base = formToCard({ name: "Lyra", tagline: "Pilot", tags: ["sci-fi"] });
    assert.deepEqual(diffCard(base, { ...base, tags: ["sci-fi"] }), {});
    assert.deepEqual(diffCard(base, { ...base, tagline: "Navigator", tags: ["sci-fi", "space"] }), {
      tagline: "Navigator",
      tags: ["sci-fi", "space"],
    });
  });

  it("validateAvatarFile accepts png/jpeg/webp and rejects svg, gif, oversize, and non-files", () => {
    assert.equal(validateAvatarFile({ type: "image/png", size: 1024 }).ok, true);
    assert.equal(validateAvatarFile({ type: "image/jpeg", size: 1024 }).ok, true);
    assert.equal(validateAvatarFile({ type: "image/webp", size: 1024 }).ok, true);

    assert.equal(validateAvatarFile({ type: "image/svg+xml", size: 100 }).ok, false);
    assert.equal(validateAvatarFile({ type: "image/gif", size: 100 }).ok, false);
    assert.equal(validateAvatarFile({ type: "image/png", size: 5 * 1024 * 1024 + 1 }).ok, false);
    assert.equal(validateAvatarFile(null).ok, false);
  });

  it("avatarPathFor passes cardSchema avatar_path rule and falls back to u for odd userIds", () => {
    const normal = avatarPathFor("user_1", "card-9", "webp");
    assert.equal(normal, "avatars/user_1/card-9.webp");
    assert.equal(validateCard({ name: "Test", avatar_path: normal }).ok, true);

    const odd = avatarPathFor("../bad user!", "card-9", "jpg");
    assert.equal(odd, "avatars/u/card-9.jpg");
    assert.equal(validateCard({ name: "Test", avatar_path: odd }).ok, true);
  });
});
