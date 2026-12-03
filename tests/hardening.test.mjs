// Role: Unit tests for P11 hardening feature (offline banner and Unauthorized safety net).
// Inputs: Node test runner, assert, Unauthorized error, and hardening register().
// Output: Pass/fail assertions for offline/online banner, auth-required throttling, and teardown.
// Threats: Thrown errors on startup, leaked window listeners, missing throttle on auth modal.
// Stack: node:test, node:assert/strict, ../js/errors.js, ../js/features/hardening/index.js

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { Unauthorized } from "../js/errors.js";
import { register as registerHardening } from "../js/features/hardening/index.js";

function makeFakeEnv({ onLine = true } = {}) {
  const winListeners = new Map();
  const docEvents = [];
  const makeNode = (tag) => ({
    tag,
    attrs: {},
    children: [],
    hidden: false,
    className: "",
    textContent: "",
    removed: false,
    setAttribute(k, v) { this.attrs[k] = String(v); },
    appendChild(c) { this.children.push(c); return c; },
    remove() { this.removed = true; },
  });

  const win = {
    navigator: { onLine },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    emit(type, evt = {}) {
      for (const fn of winListeners.get(type) ?? []) fn(evt);
    },
  };

  const doc = {
    head: makeNode("head"),
    body: makeNode("body"),
    querySelector() { return null; },
    createElement(tag) { return makeNode(tag); },
    createTextNode(t) { return { textContent: t }; },
    dispatchEvent(evt) { docEvents.push(evt); },
  };

  return { win, doc, winListeners, docEvents };
}

describe("P11 hardening feature", () => {
  it("shows and hides offline banner on window offline/online events", () => {
    const { win, doc } = makeFakeEnv({ onLine: true });
    const prevDoc = globalThis.document;
    globalThis.document = doc;
    try {
      const unsub = registerHardening({}, { win, doc });
      const banner = doc.body.children[0];
      assert.ok(banner);
      assert.equal(banner.attrs.role, "status");
      assert.equal(banner.hidden, true);

      win.emit("offline");
      assert.equal(banner.hidden, false);

      win.emit("online");
      assert.equal(banner.hidden, true);

      unsub();
      assert.equal(banner.removed, true);
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it("throttles rpb:auth-required to once per 10s for Unauthorized and ignores other errors", () => {
    const { win, doc, winListeners, docEvents } = makeFakeEnv();
    let time = 1000;
    const prevDoc = globalThis.document;
    globalThis.document = doc;
    try {
      const unsub = registerHardening({}, { win, doc, now: () => time });

      let prevented = false;
      const mkEvent = (reason) => ({
        reason,
        preventDefault() { prevented = true; },
      });

      win.emit("unhandledrejection", mkEvent(new Error("random failure")));
      assert.equal(docEvents.length, 0);

      win.emit("unhandledrejection", mkEvent(new Unauthorized("Expired")));
      assert.equal(docEvents.length, 1);
      assert.equal(docEvents[0].type, "rpb:auth-required");
      assert.equal(prevented, false);

      // Throttled within 10s
      time += 5000;
      win.emit("error", { error: new Unauthorized("Expired 2") });
      assert.equal(docEvents.length, 1);

      // Fires again after 10s
      time += 5001;
      win.emit("unhandledrejection", mkEvent(new Unauthorized("Expired 3")));
      assert.equal(docEvents.length, 2);

      unsub();
      for (const set of winListeners.values()) {
        assert.equal(set.size, 0);
      }
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it("register never throws when deps are missing or broken", () => {
    const unsub = registerHardening({}, { win: null, doc: null });
    assert.equal(typeof unsub, "function");
    unsub();
  });
});
