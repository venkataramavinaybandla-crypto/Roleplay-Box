// Role: Exports frozen runtime configuration for Roleplay Box.
// Inputs: None (static defaults; overridden only by editing this file).
// Output: Frozen config object with provider, model, feature, and budget settings.
// Threats: Accidental mutation at runtime, missing keys, invalid provider names.
// Stack: ES module (no external imports)

export const config = Object.freeze({
  LLM_PROVIDER: "gateway",
  LLM_MODEL: "base",
  DB_PROVIDER: "supabase",
  STORAGE_PROVIDER: "local",
  TTS_PROVIDER: "none",
  IMAGE_PROVIDER: "none",
  FEATURES: Object.freeze(["auth", "health", "hardening"]),
  SUPABASE_URL: "https://ltxltvsofbeuryjajsli.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_5zWnt32_unN-juYeI45iew_QxDswVcM",
  CONTEXT_TOKEN_BUDGET: 3000,
  SUMMARY_TRIGGER_MESSAGES: 24,
  KEEP_RECENT_MESSAGES: 12,
  REQUEST_TIMEOUT_MS: 30000,
});
