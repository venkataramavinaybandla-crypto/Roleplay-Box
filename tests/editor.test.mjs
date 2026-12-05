// Role: Unit tests for P4 editor pure helpers, render regression, and Node-safe page module imports.
// Inputs: Node test runner, assert, editor render/helpers, cardSchema validator, supabase characters, and library.
// Output: Pass/fail assertions for formToCard, diffCard, validateAvatarFile, avatarPathFor, and create-mode render.
// Threats: Browser global leakage at import time, unsafe avatar paths, broken diff detection, uninitialized fields.
// Stack: node:test, node:assert/strict, ../js/core/cardSchema.js, ../js/pages/editor.js, ../js/pages/library.js, ../js/adapters/db/supabase/client.js, ../js/adapters/db/supabase/characters.js

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { validateCard } from "../js/core/cardSchema.js";
import renderEditor, {
  avatarPathFor,
  diffCard,
  formToCard,
  readFieldRef,
  validateAvatarFile,
} from "../js/pages/editor.js";
import "../js/pages/library.js";
import { resetClient, setClientForTests } from "../js/adapters/db/supabase/client.js";
import supabaseCharacters from "../js/adapters/db/supabase/characters.js";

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

  it("readFieldRef handles inputs, radio groups, and missing refs with console.warn", () => {
    const warnings = [];
    const prevWarn = console.warn;
    console.warn = (msg) => warnings.push(msg);
    try {
      const refs = {
        name: { value: "Lyra" },
        visibility: [
          { checked: false, value: "private" },
          { checked: true, value: "public" },
        ],
      };
      assert.equal(readFieldRef(refs, "name"), "Lyra");
      assert.equal(readFieldRef(refs, "visibility"), "public");
      assert.equal(readFieldRef(refs, "absent"), "");
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /absent/);
    } finally {
      console.warn = prevWarn;
    }
  });

  it("renders create mode without throwing on uninitialized fieldControls and handles empty supabase list", async () => {
    setClientForTests({
      auth: {
        async getSession() {
          return { data: { session: { user: { id: "u1", email: "a@b.com" } } }, error: null };
        },
        onAuthChange() {
          return { data: { subscription: { unsubscribe() {} } } };
        },
      },
      from() {
        return {
          select() { return this; },
          order() { return this; },
          limit() { return this; },
          eq() { return this; },
          overlaps() { return this; },
          then(resolve) { return Promise.resolve({ data: [], error: null }).then(resolve); },
        };
      },
    });

    const makeNode = (tag) => ({
      tag,
      attrs: {},
      children: [],
      style: { setProperty() {} },
      hidden: false,
      checked: false,
      value: "",
      className: "",
      textContent: "",
      setAttribute(k, v) { this.attrs[k] = String(v); },
      removeAttribute(k) { delete this.attrs[k]; },
      appendChild(c) { this.children.push(c); return c; },
      addEventListener() {},
      removeEventListener() {},
    });
    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: (tag) => makeNode(tag),
      createTextNode: (t) => ({ textContent: t }),
    };
    const ac = new AbortController();
    try {
      const empty = await supabaseCharacters.list({ scope: "all" });
      assert.deepEqual(empty, []);

      let title = "";
      const node = await renderEditor({
        params: {},
        setTitle: (t) => { title = t; },
        navigate: () => {},
        signal: ac.signal,
      });
      assert.equal(title, "New character");
      assert.equal(node.tag, "section");
    } finally {
      ac.abort();
      globalThis.document = prevDoc;
      resetClient();
    }
  });
});
