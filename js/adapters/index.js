// Role: Resolves, validates, and caches configured service adapters (llm, db, storage, tts, image).
// Inputs: Adapter kind string, optional importer and config override, config provider keys.
// Output: Validated adapter object or null (for tts/image "none"); resetAdapters() for tests.
// Threats: Invalid provider names, missing adapter files, incomplete provider contracts, stale cache.
// Stack: ../config.js, ../errors.js, ./db/index.js

import { config as defaultConfig } from "../config.js";
import { NotSupported, ValidationError } from "../errors.js";
import { getDb } from "./db/index.js";

const PROVIDER_NAME_RE = /^[a-z0-9-]+$/;

const KIND_CONFIG_KEY = Object.freeze({
  llm: "LLM_PROVIDER",
  db: "DB_PROVIDER",
  storage: "STORAGE_PROVIDER",
  tts: "TTS_PROVIDER",
  image: "IMAGE_PROVIDER",
});

const REQUIRED_METHODS = Object.freeze({
  llm: ["streamChat", "complete", "health"],
  storage: ["upload", "getUrl", "remove"],
  tts: ["speak"],
  image: ["generate"],
});

const NULLABLE_KINDS = new Set(["tts", "image"]);
const cache = new Map();

export async function getAdapter(kind, { importer, config = defaultConfig } = {}) {
  const configKey = KIND_CONFIG_KEY[kind];
  if (!configKey) {
    throw new NotSupported(`Unknown adapter kind: "${String(kind)}"`);
  }

  const provider = config?.[configKey];
  if (provider === "none" && NULLABLE_KINDS.has(kind)) {
    return null;
  }

  if (typeof provider !== "string" || !PROVIDER_NAME_RE.test(provider)) {
    throw new ValidationError(`Invalid provider name for ${kind}: "${String(provider)}"`);
  }

  if (provider === "none") {
    throw new NotSupported(`Adapter kind "${kind}" cannot use provider "none"`);
  }

  const cacheKey = `${kind}:${provider}`;
  if (cache.has(cacheKey)) {
    return cache.get(cacheKey);
  }

  if (kind === "db") {
    const db = await getDb({ provider, importer });
    cache.set(cacheKey, db);
    return db;
  }

  const load = importer ?? ((specifier) => import(specifier));
  let mod;
  try {
    mod = await load(`./${kind}/${provider}.js`);
  } catch (error) {
    throw new NotSupported(`Adapter "${kind}/${provider}" could not be loaded`, { cause: error });
  }

  const adapter = mod?.default;
  if (!adapter || typeof adapter !== "object") {
    throw new NotSupported(`Adapter "${kind}/${provider}" must have a default object export`);
  }

  for (const method of REQUIRED_METHODS[kind]) {
    if (typeof adapter[method] !== "function") {
      throw new NotSupported(`Adapter "${kind}/${provider}" missing required method "${method}"`);
    }
  }

  cache.set(cacheKey, adapter);
  return adapter;
}

export function resetAdapters() {
  cache.clear();
}
