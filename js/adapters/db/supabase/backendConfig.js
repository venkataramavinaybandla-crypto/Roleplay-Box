// Role: Supabase-backed reader for the live gateway tunnel URL in backend_config.
// Inputs: Supabase client via getClient() querying backend_config for key "gateway_url".
// Output: Default object { getGatewayUrl } returning a validated URL string or "".
// Threats: Unvalidated DB URLs, network/Supabase failures, missing backend_config row.
// Stack: ./client.js

import { getClient, toAppError } from "./client.js";

function validateGatewayUrl(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "";
  }
  const isHttps = parsed.protocol === "https:";
  const isLocalHttp =
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
  if (!isHttps && !isLocalHttp) return "";
  return trimmed.replace(/\/+$/, "");
}

export async function getGatewayUrl() {
  try {
    const client = await getClient();
    const { data, error } = await client
      .from("backend_config")
      .select("value")
      .eq("key", "gateway_url")
      .maybeSingle();
    if (error) {
      throw toAppError(error, "Failed to load gateway URL");
    }
    return validateGatewayUrl(data?.value);
  } catch (err) {
    throw toAppError(err, "Failed to load gateway URL");
  }
}

export default {
  getGatewayUrl,
};
