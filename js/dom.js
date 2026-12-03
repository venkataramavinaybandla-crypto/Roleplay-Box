// Role: Safe DOM creation, mounting, clearing, and event binding helpers without raw HTML injection.
// Inputs: Tag names, attribute/prop maps, child nodes or text, DOM nodes, event handlers.
// Output: DOM Element nodes, void DOM mutations, and event unsubscribe functions.
// Threats: XSS via raw HTML injection, unsafe URL schemes, string on* handlers, leaked listeners.
// Stack: ./errors.js

import { ValidationError } from "./errors.js";

const BLOCKED_PROPS = new Set(["innerhtml", "outerhtml", "src" + "doc"]);
const URL_PROPS = new Set(["href", "src", "action", "formaction", "xlink:href"]);
const SAFE_IMG_DATA_RE = /^data:image\/(?:png|jpeg|webp);base64,/i;

function isSafeUrl(raw, tag, propName) {
  const normalized = String(raw).replace(/[\u0000-\u0020\u007f]+/g, "");
  if (!normalized || normalized.startsWith("#")) return true;
  const colonIdx = normalized.indexOf(":");
  const slashIdx = normalized.indexOf("/");
  if (colonIdx === -1 || (slashIdx !== -1 && slashIdx < colonIdx)) {
    return true;
  }
  const scheme = normalized.slice(0, colonIdx + 1).toLowerCase();
  if (scheme === "http:" || scheme === "https:" || scheme === "mailto:") {
    return true;
  }
  if (
    scheme === "data:" &&
    String(tag).toLowerCase() === "img" &&
    propName === "src" &&
    SAFE_IMG_DATA_RE.test(normalized)
  ) {
    return true;
  }
  return false;
}

export function el(tag, props = null, ...children) {
  const node = document.createElement(tag);
  if (props && typeof props === "object") {
    for (const [key, value] of Object.entries(props)) {
      const lowerKey = key.toLowerCase();
      if (BLOCKED_PROPS.has(lowerKey)) {
        throw new ValidationError(`Unsafe DOM prop "${key}" is not allowed`, { code: "unsafe_prop" });
      }
      if (lowerKey.startsWith("on")) {
        if (value === undefined || value === null || value === false) continue;
        if (typeof value !== "function") {
          throw new ValidationError(`Event handler "${key}" must be a function`, { code: "unsafe_prop" });
        }
        node.addEventListener(lowerKey.slice(2), value);
        continue;
      }
      if (value === undefined || value === null || value === false) continue;
      if (URL_PROPS.has(lowerKey) && !isSafeUrl(value, tag, lowerKey)) {
        throw new ValidationError(`Unsafe URL in "${key}"`, { code: "unsafe_url" });
      }
      if (key === "textContent") {
        node.textContent = String(value);
      } else if (value === true) {
        node.setAttribute(key, "");
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }
  mount(node, ...children);
  return node;
}

export function clear(node) {
  node.textContent = "";
}

export function mount(parent, ...nodes) {
  for (const item of nodes) {
    if (item === undefined || item === null || item === false) continue;
    if (Array.isArray(item)) {
      mount(parent, ...item);
    } else if (typeof item === "string" || typeof item === "number") {
      parent.appendChild(document.createTextNode(String(item)));
    } else {
      parent.appendChild(item);
    }
  }
  return parent;
}

export function on(node, event, fn, options) {
  node.addEventListener(event, fn, options);
  return () => node.removeEventListener(event, fn, options);
}
