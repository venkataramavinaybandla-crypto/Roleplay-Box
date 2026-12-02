// Role: Composes domain-specific database modules for the active DB provider.
// Inputs: Provider name string and optional custom importer function.
// Output: Composed DB object with required and optional domain modules.
// Threats: Missing required domains, unguarded optional domains, invalid provider names.
// Stack: ../../errors.js

import { NotSupported, ValidationError } from "../../errors.js";

const PROVIDER_NAME_RE = /^[a-z0-9-]+$/;
const REQUIRED_DOMAINS = Object.freeze(["auth", "characters", "chats", "messages", "memories"]);
const OPTIONAL_DOMAINS = Object.freeze(["jobs", "backendConfig"]);

function createUnsupportedDomain(provider, domain) {
  return new Proxy(
    {},
    {
      get(_, prop) {
        if (typeof prop === "symbol" || prop === "then") return undefined;
        return () => {
          throw new NotSupported(
            `DB provider "${provider}" does not support optional domain "${domain}"`,
          );
        };
      },
    },
  );
}

export async function getDb({ provider, importer } = {}) {
  if (typeof provider !== "string" || !PROVIDER_NAME_RE.test(provider)) {
    throw new ValidationError(`Invalid DB provider name: "${String(provider)}"`);
  }

  const load = importer ?? ((specifier) => import(specifier));
  const db = {};

  for (const domain of REQUIRED_DOMAINS) {
    let mod;
    try {
      mod = await load(`./${provider}/${domain}.js`);
    } catch (error) {
      throw new NotSupported(
        `DB provider "${provider}" missing required domain "${domain}"`,
        { cause: error },
      );
    }
    if (!mod?.default || typeof mod.default !== "object") {
      throw new NotSupported(
        `DB provider "${provider}" domain "${domain}" must export a default object`,
      );
    }
    db[domain] = mod.default;
  }

  for (const domain of OPTIONAL_DOMAINS) {
    try {
      const mod = await load(`./${provider}/${domain}.js`);
      db[domain] =
        mod?.default && typeof mod.default === "object"
          ? mod.default
          : createUnsupportedDomain(provider, domain);
    } catch {
      db[domain] = createUnsupportedDomain(provider, domain);
    }
  }

  return db;
}
