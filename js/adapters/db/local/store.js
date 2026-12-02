// Role: Persistence and identity helpers for local DB and storage adapters.
// Inputs: Store keys, fallback values, and globalThis.localStorage when available.
// Output: Store read/write handles, IDs, ISO timestamps, monotonic seq, and currentUser().
// Threats: Corrupt JSON in localStorage, storage quota exhaustion, counter collision across writes.
// Stack: ../../../errors.js

import { DbError } from "../../../errors.js";

const PREFIX = "rpb:";
const memoryStore = new Map();

function clone(value) {
  if (value === undefined || value === null || typeof value !== "object") {
    return value;
  }
  return JSON.parse(JSON.stringify(value));
}

function getLocalStorage() {
  try {
    return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

export function createStore(key, fallback) {
  const fullKey = `${PREFIX}${key}`;
  return {
    read() {
      const ls = getLocalStorage();
      if (ls) {
        const raw = ls.getItem(fullKey);
        if (raw === null) return clone(fallback);
        try {
          return JSON.parse(raw);
        } catch (err) {
          console.warn(`Corrupt JSON in localStorage for "${fullKey}", using fallback`, err);
          return clone(fallback);
        }
      }
      if (!memoryStore.has(fullKey)) return clone(fallback);
      try {
        return JSON.parse(memoryStore.get(fullKey));
      } catch (err) {
        console.warn(`Corrupt JSON in memory store for "${fullKey}", using fallback`, err);
        return clone(fallback);
      }
    },
    write(value) {
      const raw = JSON.stringify(value);
      const ls = getLocalStorage();
      if (ls) {
        try {
          ls.setItem(fullKey, raw);
        } catch (err) {
          if (
            err?.name === "QuotaExceededError" ||
            err?.code === 22 ||
            err?.code === 1014 ||
            /quota/i.test(err?.message || "")
          ) {
            throw new DbError("Local storage quota exceeded", { code: "quota", cause: err });
          }
          throw new DbError("Local storage write failed", { code: "write_failed", cause: err });
        }
        return;
      }
      memoryStore.set(fullKey, raw);
    },
  };
}

export function newId() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function nowIso() {
  return new Date().toISOString();
}

const seqStore = createStore("seq", 0);

export function nextSeq() {
  const next = Number(seqStore.read() || 0) + 1;
  seqStore.write(next);
  return next;
}

const authStore = createStore("auth", null);
const GUEST_USER = Object.freeze({
  id: "local-user",
  email: "guest@local",
  display_name: "Guest",
});

export function currentUser() {
  const stored = authStore.read();
  if (stored && typeof stored === "object" && typeof stored.id === "string") {
    return { ...stored };
  }
  return { ...GUEST_USER };
}

export function resetMemoryStore() {
  memoryStore.clear();
}
