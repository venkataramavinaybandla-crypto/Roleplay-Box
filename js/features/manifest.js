// Role: Dynamically loads enabled feature modules and registers their slot contributions.
// Inputs: Config with FEATURES[], slots registry, adapters, and optional custom importer function.
// Output: Promise resolving to { loaded: string[], failed: Array<{ name: string, error: Error }> }.
// Threats: Invalid feature names (path traversal), throwing feature modules blocking app startup.
// Stack: ../errors.js

import { ValidationError } from "../errors.js";

const FEATURE_NAME_RE = /^[a-z0-9-]+$/;

export async function loadFeatures({ config, slots, adapters, importer } = {}) {
  const load = importer ?? ((specifier) => import(specifier));
  const features = Array.isArray(config?.FEATURES) ? config.FEATURES : [];
  const loaded = [];
  const failed = [];

  for (const name of features) {
    if (typeof name !== "string" || !FEATURE_NAME_RE.test(name)) {
      failed.push({
        name,
        error: new ValidationError(`Invalid feature name: "${String(name)}"`),
      });
      continue;
    }

    try {
      const mod = await load(`./${name}/index.js`);
      if (typeof mod?.register !== "function") {
        throw new ValidationError(`Feature "${name}" does not export register()`);
      }
      await mod.register({ slots, config, adapters });
      loaded.push(name);
    } catch (error) {
      failed.push({ name, error });
    }
  }

  return { loaded, failed };
}
