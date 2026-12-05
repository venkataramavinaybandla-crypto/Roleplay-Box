// Role: Lazy Supabase client singleton, session helpers, UUID check, and error mapper.
// Inputs: Runtime config (SUPABASE_URL, SUPABASE_ANON_KEY), optional createClient/test fake.
// Output: Singleton Supabase client, getSession, requireUser, isUuid, and toAppError.
// Threats: Eager CDN import in Node, hash-routing break from implicit OAuth, unmapped SQL errors.
// Stack: ../../../config.js, ../../../errors.js

import { config as defaultConfig } from "../../../config.js";
import { AppError, DbError, RateLimited, Unauthorized, ValidationError } from "../../../errors.js";

export const SUPABASE_JS_URL = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let singleton = null;
let pendingClient = null;
let testClient = null;

export function isUuid(s) {
  return typeof s === "string" && UUID_RE.test(s);
}

export function setClientForTests(fake) {
  pendingClient = null;
  testClient = fake;
}

export function resetClient() {
  singleton = null;
  pendingClient = null;
  testClient = null;
}

export async function getClient({ config = defaultConfig, createClient } = {}) {
  if (testClient) return testClient;
  if (singleton) return singleton;
  if (pendingClient) return pendingClient;

  const url = config?.SUPABASE_URL;
  const key = config?.SUPABASE_ANON_KEY;
  if (typeof url !== "string" || !url.startsWith("https://") || typeof key !== "string" || key.trim() === "") {
    throw new DbError("Set SUPABASE_URL and SUPABASE_ANON_KEY in js/config.js", { code: "config" });
  }

  pendingClient = (async () => {
    try {
      let factory = createClient;
      if (typeof factory !== "function") {
        const mod = await import(SUPABASE_JS_URL);
        factory = mod.createClient;
      }

      singleton = factory(url, key, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          flowType: "pkce",
          detectSessionInUrl: true,
        },
      });
      return singleton;
    } finally {
      pendingClient = null;
    }
  })();

  return pendingClient;
}

export async function getSession(opts) {
  const client = await getClient(opts);
  const { data, error } = await client.auth.getSession();
  if (error) throw toAppError(error, "Failed to read session");
  return data?.session ?? null;
}

export async function requireUser(opts) {
  const session = await getSession(opts);
  if (!session?.user) {
    throw new Unauthorized("Sign in to continue.");
  }
  return session.user;
}

export function toAppError(err, ctx = "") {
  if (err instanceof AppError) return err;
  const msg = String(err?.message || "");
  const code = String(err?.code || "");
  const status = Number(err?.status || 0);

  if (err instanceof TypeError || /fetch|network/i.test(msg)) {
    return new DbError(ctx || "Network error", { code: "network", cause: err });
  }
  if (status === 401 || /jwt/i.test(msg)) {
    return new Unauthorized(msg || "Unauthorized", { cause: err });
  }
  if (status === 429) {
    return new RateLimited(msg || "Rate limited", { cause: err });
  }
  if (code === "PGRST116" || code === "22P02") {
    return new DbError(ctx || "Not found", { code: "not_found", cause: err });
  }
  if (code === "42501" || /row-level security/i.test(msg)) {
    return new DbError(ctx || "Forbidden", { code: "forbidden", cause: err });
  }
  if (code === "23514") {
    return new ValidationError(msg || "Validation failed", { cause: err });
  }
  if (code === "23503") {
    return new DbError(ctx || "Invalid reference", { code: "invalid_reference", cause: err });
  }
  return new DbError(ctx || msg || "Database error", { code: "db", cause: err });
}
