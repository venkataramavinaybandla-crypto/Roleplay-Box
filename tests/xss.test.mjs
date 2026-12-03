// Role: Static XSS audit across js/ and index.html plus runtime checks for js/dom.js el() guards.
// Inputs: Node fs/path, index.html, all js/**/*.js files, and el() from ../js/dom.js.
// Output: Pass/fail assertions for banned DOM/eval patterns and el() prop/URL sanitization.
// Threats: Raw HTML sinks, unsafe URL schemes, inline scripts, unguarded target=_blank links.
// Stack: node:test, node:assert/strict, node:fs, node:path, ../js/dom.js, ../js/errors.js

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { el } from "../js/dom.js";
import { ValidationError } from "../js/errors.js";

const ROOT = path.resolve(import.meta.dirname, "..");

function walkJs(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkJs(full));
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      out.push(full);
    }
  }
  return out;
}

describe("P11 XSS static audit and dom.js guard", () => {
  it("contains no banned HTML/eval/JS-URL sinks in js/", () => {
    const files = walkJs(path.join(ROOT, "js"));
    assert.ok(files.length > 0);

    const banned = [
      { name: "innerHTML", re: /\binnerHTML\b/ },
      { name: "outerHTML", re: /\bouterHTML\b/ },
      { name: "insertAdjacentHTML", re: /\binsertAdjacentHTML\b/ },
      { name: "document.write", re: /\bdocument\.write\b/ },
      { name: "eval(", re: /\beval\s*\(/ },
      { name: "new Function", re: /\bnew\s+Function\b/ },
      { name: "string setTimeout/setInterval", re: /\b(?:setTimeout|setInterval)\s*\(\s*['"`]/ },
      { name: "createContextualFragment", re: /\bcreateContextualFragment\b/ },
      { name: "srcdoc", re: /\bsrcdoc\b/ },
      { name: "javascript: string", re: /['"`]\s*javascript:/i },
    ];

    for (const file of files) {
      const text = fs.readFileSync(file, "utf8");
      const rel = path.relative(ROOT, file);
      for (const rule of banned) {
        assert.equal(rule.re.test(text), false, `${rel} matched banned pattern: ${rule.name}`);
      }
      if (/_blank/i.test(text)) {
        assert.match(text, /noopener/i, `${rel} uses _blank without noopener`);
      }
    }
  });

  it("index.html has no inline script or inline on*= event attributes", () => {
    const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
    const scriptMatches = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    for (const m of scriptMatches) {
      assert.match(m[1], /\bsrc\s*=/i, "script tag in index.html must use src=");
      assert.equal(m[2].trim(), "", "script tag in index.html must have empty body");
    }
    assert.equal(/\son[a-z]+\s*=/i.test(html), false, "index.html must not have inline on*= handlers");
  });

  it("el() blocks dangerous props/URLs and allows safe ones", () => {
    const makeNode = (tag) => ({
      tag,
      attrs: {},
      listeners: {},
      children: [],
      textContent: "",
      setAttribute(k, v) { this.attrs[k] = String(v); },
      addEventListener(e, fn) { this.listeners[e] = fn; },
      appendChild(c) { this.children.push(c); return c; },
    });
    const prevDoc = globalThis.document;
    globalThis.document = {
      createElement: (tag) => makeNode(tag),
      createTextNode: (t) => ({ textContent: t }),
    };

    try {
      for (const prop of ["innerHTML", "outerHTML", "srcdoc"]) {
        assert.throws(() => el("div", { [prop]: "<img src=x>" }), ValidationError);
      }
      assert.throws(() => el("button", { onclick: "alert(1)" }), ValidationError);

      for (const badUrl of [
        "javascript:alert(1)",
        "  JaVa\tScRiPt:alert(1)",
        "\u0000javascript:alert(1)",
        "vbscript:msgbox(1)",
        "data:text/html,<script>alert(1)</script>",
      ]) {
        assert.throws(() => el("a", { href: badUrl }, "bad"), ValidationError);
      }
      assert.throws(() => el("img", { src: "data:image/svg+xml;base64,PHN2Zz4=" }), ValidationError);
      assert.throws(() => el("a", { href: "data:image/png;base64,iVBOR" }), ValidationError);

      let clicked = false;
      const btn = el("button", { onclick: () => { clicked = true; } }, "ok");
      btn.listeners.click();
      assert.equal(clicked, true);

      assert.equal(el("a", { href: "https://example.com" }).attrs.href, "https://example.com");
      assert.equal(el("a", { href: "http://localhost:8000" }).attrs.href, "http://localhost:8000");
      assert.equal(el("a", { href: "mailto:a@b.com" }).attrs.href, "mailto:a@b.com");
      assert.equal(el("a", { href: "#/chat/1" }).attrs.href, "#/chat/1");
      assert.equal(el("img", { src: "favicon.png" }).attrs.src, "favicon.png");
      assert.equal(
        el("img", { src: "data:image/png;base64,iVBORw0KGgo=" }).attrs.src,
        "data:image/png;base64,iVBORw0KGgo=",
      );
    } finally {
      globalThis.document = prevDoc;
    }
  });
});
