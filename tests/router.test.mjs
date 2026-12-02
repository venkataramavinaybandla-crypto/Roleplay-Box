// Role: Unit tests for P2 pure hash route parsing and validation rules.
// Inputs: Node test runner, assert, and parseRoute from js/router.js.
// Output: Pass/fail assertions for valid routes, query params, and rejected malformed hashes.
// Threats: Path traversal via encoded slashes, uppercase/invalid page names, oversized IDs.
// Stack: node:test, node:assert/strict, ../js/router.js

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { parseRoute } from "../js/router.js";

describe("P2 router parseRoute", () => {
  it("parses empty and root hashes as home", () => {
    assert.equal(parseRoute("").page, "home");
    assert.equal(parseRoute("#").page, "home");
    assert.equal(parseRoute("#/").page, "home");
  });

  it("parses single-segment and id routes with optional trailing slash", () => {
    assert.equal(parseRoute("#/explore").page, "explore");
    assert.equal(parseRoute("#/explore/").page, "explore");

    const charRoute = parseRoute("#/character/abc-1");
    assert.equal(charRoute.page, "character");
    assert.deepEqual(charRoute.params, { id: "abc-1" });

    const chatRoute = parseRoute("#/chat/AbC_9/");
    assert.equal(chatRoute.page, "chat");
    assert.deepEqual(chatRoute.params, { id: "AbC_9" });
  });

  it("parses query parameters via URLSearchParams", () => {
    const route = parseRoute("#/explore?q=elf&tag=fantasy");
    assert.equal(route.page, "explore");
    assert.equal(route.query.get("q"), "elf");
    assert.equal(route.query.get("tag"), "fantasy");
  });

  it("rejects invalid page names, bad ids, long ids, >2 segments, and encoded slashes", () => {
    assert.equal(parseRoute("#/Explore"), null);
    assert.equal(parseRoute("#/my page"), null);
    assert.equal(parseRoute("#/character/bad$id"), null);
    assert.equal(parseRoute(`#/character/${"a".repeat(65)}`), null);
    assert.equal(parseRoute("#/a/b/c"), null);
    assert.equal(parseRoute("#/character/a%2Fb"), null);
    assert.equal(parseRoute("#/character/a%2fb"), null);
  });
});
