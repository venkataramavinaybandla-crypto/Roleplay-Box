// Role: Manages named UI extension slots for feature modules to register and render into.
// Inputs: Slot names, contribution descriptors ({ id, order, render }), containers, context.
// Output: Ordered contributions list, rendered slot content, ValidationError on invalid input.
// Threats: Unknown slot names, duplicate contribution IDs, unsorted render order, invalid render fn.
// Stack: ./errors.js

import { ValidationError } from "./errors.js";

export const SLOT_NAMES = Object.freeze([
  "header.actions",
  "header.status",
  "editor.extra",
  "chat.toolbar",
  "message.actions",
  "routes",
]);

const registry = new Map(SLOT_NAMES.map((name) => [name, []]));

function assertSlot(slot) {
  if (!registry.has(slot)) {
    throw new ValidationError(`Unknown slot name: "${String(slot)}"`);
  }
}

export function provide(slot, contribution) {
  assertSlot(slot);
  if (!contribution || typeof contribution !== "object") {
    throw new ValidationError("Slot contribution must be an object");
  }
  const { id, order = 0, render } = contribution;
  if (typeof id !== "string" || id.trim() === "") {
    throw new ValidationError("Slot contribution requires a non-empty string id");
  }
  if (typeof render !== "function") {
    throw new ValidationError(`Slot contribution "${id}" requires a render function`);
  }
  const list = registry.get(slot);
  if (list.some((item) => item.id === id)) {
    throw new ValidationError(`Duplicate contribution id "${id}" in slot "${slot}"`);
  }
  list.push({
    id,
    order: typeof order === "number" && Number.isFinite(order) ? order : 0,
    render,
  });
}

export function contributions(slot) {
  assertSlot(slot);
  return [...registry.get(slot)].sort((a, b) => a.order - b.order);
}

export function fill(slot, container, ctx) {
  const items = contributions(slot);
  for (const item of items) {
    const result = item.render(container, ctx);
    if (
      result &&
      container &&
      typeof container.appendChild === "function" &&
      result !== container &&
      typeof result === "object" &&
      "nodeType" in result
    ) {
      container.appendChild(result);
    }
  }
}

export function resetSlots() {
  for (const list of registry.values()) {
    list.length = 0;
  }
}
