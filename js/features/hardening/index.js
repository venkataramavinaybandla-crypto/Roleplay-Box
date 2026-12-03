// Role: Runtime hardening feature providing an offline banner and Unauthorized auth-modal safety net.
// Inputs: Feature context ({ slots, config, adapters }) and optional test deps ({ win, doc, now }).
// Output: Teardown function removing window listeners and banner DOM node.
// Threats: Auth modal spam loops, swallowed unhandled rejections, unguarded window/document in Node.
// Stack: ../../dom.js, ../../errors.js

import { el, on } from "../../dom.js";
import { Unauthorized } from "../../errors.js";

const AUTH_THROTTLE_MS = 10 * 1000;
const STYLESHEET_HREF = "css/components/hardening.css";

function ensureStyles(doc) {
  if (!doc?.head || typeof doc.createElement !== "function") return;
  if (doc.querySelector?.(`link[rel="stylesheet"][href="${STYLESHEET_HREF}"]`)) return;
  const link = doc.createElement("link");
  link.setAttribute("rel", "stylesheet");
  link.setAttribute("href", STYLESHEET_HREF);
  doc.head.appendChild(link);
}

function isUnauthorized(err) {
  return err instanceof Unauthorized || err?.name === "Unauthorized";
}

function dispatchAuthRequired(doc) {
  if (!doc || typeof doc.dispatchEvent !== "function") return;
  const evt =
    typeof globalThis.CustomEvent === "function"
      ? new globalThis.CustomEvent("rpb:auth-required")
      : { type: "rpb:auth-required" };
  doc.dispatchEvent(evt);
}

export function register(_ctx = {}, deps = {}) {
  try {
    const win = deps.win !== undefined ? deps.win : globalThis.window;
    const doc = deps.doc !== undefined ? deps.doc : globalThis.document;
    const getNow = deps.now ?? (() => Date.now());

    ensureStyles(doc);

    let banner = null;
    if (doc?.body && typeof doc.createElement === "function") {
      banner = el(
        "div",
        { class: "offline-banner", role: "status", "aria-live": "polite" },
        "You're offline. Reconnect to keep chatting.",
      );
      banner.hidden = win?.navigator?.onLine !== false;
      doc.body.appendChild(banner);
    }

    const unsubs = [];
    if (win?.addEventListener) {
      unsubs.push(
        on(win, "offline", () => {
          if (banner) banner.hidden = false;
        }),
      );
      unsubs.push(
        on(win, "online", () => {
          if (banner) banner.hidden = true;
        }),
      );

      let lastAuthAt = -Infinity;
      const maybeTriggerAuth = (err) => {
        if (!isUnauthorized(err)) return;
        const t = getNow();
        if (t - lastAuthAt < AUTH_THROTTLE_MS) return;
        lastAuthAt = t;
        dispatchAuthRequired(doc);
      };

      unsubs.push(
        on(win, "unhandledrejection", (event) => {
          maybeTriggerAuth(event?.reason);
        }),
      );
      unsubs.push(
        on(win, "error", (event) => {
          maybeTriggerAuth(event?.error);
        }),
      );
    }

    return () => {
      for (const unsub of unsubs) {
        try {
          unsub();
        } catch {
          // ignore teardown errors
        }
      }
      try {
        banner?.remove?.();
      } catch {
        // ignore teardown errors
      }
    };
  } catch {
    return () => {};
  }
}
