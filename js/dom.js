// Role: Safe DOM creation, mounting, clearing, and event binding helpers without innerHTML.
// Inputs: Tag names, attribute/prop maps, child nodes or text, DOM nodes, event handlers.
// Output: DOM Element nodes, void DOM mutations, and event unsubscribe functions.
// Threats: XSS via raw HTML injection, memory leaks from unremoved listeners, null node access.
// Stack: ES module (browser DOM APIs used only at call time)

export function el(tag, props = null, ...children) {
  const node = document.createElement(tag);
  if (props && typeof props === "object") {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "textContent") {
        node.textContent = String(value);
      } else if (key.startsWith("on") && typeof value === "function") {
        node.addEventListener(key.slice(2).toLowerCase(), value);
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
