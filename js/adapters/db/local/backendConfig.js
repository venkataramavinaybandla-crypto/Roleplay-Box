// Role: Local storage-backed gateway URL configuration and dev helper for Roleplay Box.
// Inputs: Gateway URL string passed to setGatewayUrl() or stored under rpb:gateway_url.
// Output: Default object { getGatewayUrl, setGatewayUrl } with validated URL strings.
// Threats: Non-HTTPS non-local URLs, trailing slash drift, invalid input types.
// Stack: ./store.js, ../../../errors.js

import { createStore } from "./store.js";
import { ValidationError } from "../../../errors.js";

const gatewayUrlStore = createStore("gateway_url", "");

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
  return validateGatewayUrl(gatewayUrlStore.read());
}

export async function setGatewayUrl(url) {
  const validated = validateGatewayUrl(url);
  if (!validated) {
    throw new ValidationError(
      "Invalid gateway URL: must be https (or http for localhost/127.0.0.1).",
      { code: "invalid_gateway_url" },
    );
  }
  gatewayUrlStore.write(validated);
  return validated;
}

export default {
  getGatewayUrl,
  setGatewayUrl,
};
