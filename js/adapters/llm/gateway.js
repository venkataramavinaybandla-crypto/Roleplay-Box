// Role: Gateway LLM adapter calling the Colab FastAPI /health and /v1/chat/completions endpoints.
// Inputs: Config, lazy DB adapter (gateway URL + Bearer token), fetchImpl, now(), and chat/health params.
// Output: Provider { streamChat, complete, health } with SSE streaming, caching, timeouts, and error mapping.
// Threats: Hung streams, tunnel URL rotation mid-session, missing auth token, non-JSON error responses.
// Stack: ../../config.js, ../../errors.js, ../../core/sse.js, ../index.js

import { config as defaultConfig } from "../../config.js";
import {
  AppError,
  GatewayDown,
  LlmError,
  RateLimited,
  Unauthorized,
  ValidationError,
} from "../../errors.js";
import { parseSSE } from "../../core/sse.js";
import { getAdapter } from "../index.js";

const URL_CACHE_MS = 5 * 60 * 1000;
const HEALTH_CACHE_MS = 30 * 1000;
const HEALTH_STALE_MS = 60 * 1000;
const HEALTH_TIMEOUT_MS = 5 * 1000;
const HEADER_TIMEOUT_MS = 90 * 1000;
const IDLE_TIMEOUT_MS = 45 * 1000;
const COMPLETE_TIMEOUT_MS = 120 * 1000;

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

function makeAbortError() {
  return new DOMException("Aborted", "AbortError");
}

function isAbortError(err) {
  return err?.name === "AbortError";
}

async function readErrorBody(response) {
  try {
    const text = await response.text();
    if (!text) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function mapHttpError(response, body) {
  const status = response?.status || 0;
  const code = typeof body?.error?.code === "string" ? body.error.code : "";
  const rawMsg = typeof body?.error?.message === "string" ? body.error.message : "";
  const retryAfter = response?.headers?.get?.("Retry-After") || "";

  if (code === "unauthorized" || status === 401) {
    return new Unauthorized(rawMsg || "Sign in to continue.");
  }
  if (code === "rate_limited" || status === 429) {
    if (code === "busy") {
      return new ValidationError(rawMsg || "The story engine is busy.", { code: "busy" });
    }
    const base = rawMsg || "Rate limit exceeded.";
    const msg = retryAfter && !base.includes(retryAfter) ? `${base} Retry after ${retryAfter}s.` : base;
    return new RateLimited(msg, { code: code || "rate_limited" });
  }
  if (code === "busy") {
    return new ValidationError(rawMsg || "The story engine is busy.", { code: "busy" });
  }
  if (code === "engine_down" || code === "overloaded" || code === "auth_unavailable") {
    return new GatewayDown(rawMsg || "Story engine is unavailable.", { code });
  }
  if (
    code === "model_not_loaded" ||
    code === "bad_request" ||
    code === "blocked" ||
    code === "too_large" ||
    code === "upstream_error" ||
    code === "internal"
  ) {
    return new LlmError(rawMsg || "Story engine error.", { code });
  }
  if (status === 502 || status === 503 || status === 504) {
    return new GatewayDown(rawMsg || "Story engine is unavailable.", { code: code || "gateway_down" });
  }
  return new LlmError(rawMsg || `Gateway request failed (${status || "error"}).`, {
    code: code || "llm_error",
  });
}

export function createGatewayLlm({ config = defaultConfig, getDb, fetchImpl, now } = {}) {
  const resolveDb = getDb ?? (() => getAdapter("db", { config }));
  const doFetch = (...args) => (fetchImpl ?? globalThis.fetch)(...args);
  const getNow = now ?? (() => Date.now());

  let cachedUrl = "";
  let cachedUrlAt = 0;
  let cachedHealth = null;
  let cachedHealthAt = 0;

  async function getGatewayUrl({ bypassCache = false } = {}) {
    if (!bypassCache && cachedUrl && getNow() - cachedUrlAt < URL_CACHE_MS) {
      return cachedUrl;
    }
    const db = await resolveDb();
    const raw = await db.backendConfig.getGatewayUrl();
    const valid = validateGatewayUrl(raw);
    if (!valid) {
      cachedUrl = "";
      cachedUrlAt = 0;
      throw new GatewayDown("No valid gateway URL yet. Start the gateway.", { code: "no_gateway" });
    }
    cachedUrl = valid;
    cachedUrlAt = getNow();
    return valid;
  }

  async function health() {
    if (cachedHealth && getNow() - cachedHealthAt < HEALTH_CACHE_MS) {
      return cachedHealth;
    }

    let url;
    try {
      url = await getGatewayUrl();
    } catch {
      cachedHealth = { ok: false, reachable: false, reason: "no_gateway" };
      cachedHealthAt = getNow();
      return cachedHealth;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
    try {
      const response = await doFetch(`${url}/health`, {
        method: "GET",
        headers: { "ngrok-skip-browser-warning": "1" },
        signal: controller.signal,
      });
      if (!response?.ok) {
        cachedHealth = { ok: false, reachable: false, reason: "unreachable" };
        cachedHealthAt = getNow();
        return cachedHealth;
      }
      const body = await response.json();
      cachedHealth = { ...(body && typeof body === "object" ? body : {}), reachable: true };
      cachedHealthAt = getNow();
      return cachedHealth;
    } catch {
      cachedHealth = { ok: false, reachable: false, reason: "unreachable" };
      cachedHealthAt = getNow();
      return cachedHealth;
    } finally {
      clearTimeout(timer);
    }
  }

  async function getAccessToken() {
    const db = await resolveDb();
    const token = await db.auth.getAccessToken();
    if (typeof token !== "string" || !token.trim()) {
      throw new Unauthorized("Sign in to continue.");
    }
    return token.trim();
  }

  async function postChatWithRetry({ url, token, payload, signal, timeoutMs }) {
    async function attempt(targetUrl) {
      const controller = new AbortController();
      let timedOut = false;
      let callerAborted = Boolean(signal?.aborted);
      const onCallerAbort = () => {
        callerAborted = true;
        controller.abort(signal.reason);
      };
      signal?.addEventListener("abort", onCallerAbort, { once: true });
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);

      try {
        const response = await doFetch(`${targetUrl}/v1/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "ngrok-skip-browser-warning": "1",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        return { response, controller, isCallerAborted: () => callerAborted || Boolean(signal?.aborted) };
      } catch (err) {
        if (callerAborted || signal?.aborted) {
          throw isAbortError(err) ? err : makeAbortError();
        }
        if (timedOut) {
          throw new GatewayDown("The story engine took too long to respond.", {
            code: "timeout",
            cause: err,
          });
        }
        throw err;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onCallerAbort);
      }
    }

    try {
      return await attempt(url);
    } catch (err) {
      if (isAbortError(err) || err instanceof AppError) {
        throw err;
      }
      let freshUrl = url;
      try {
        freshUrl = await getGatewayUrl({ bypassCache: true });
      } catch (urlErr) {
        if (urlErr instanceof GatewayDown) throw urlErr;
        throw new GatewayDown("Can't reach the story engine.", { code: "unreachable", cause: err });
      }
      if (freshUrl !== url) {
        try {
          return await attempt(freshUrl);
        } catch (retryErr) {
          if (isAbortError(retryErr) || retryErr instanceof AppError) {
            throw retryErr;
          }
          throw new GatewayDown("Can't reach the story engine.", {
            code: "unreachable",
            cause: retryErr,
          });
        }
      }
      throw new GatewayDown("Can't reach the story engine.", { code: "unreachable", cause: err });
    }
  }

  async function* streamChat({ messages, model, temperature, maxTokens, signal } = {}) {
    if (signal?.aborted) {
      throw makeAbortError();
    }

    if (!cachedHealth || getNow() - cachedHealthAt >= HEALTH_STALE_MS) {
      await health();
    }
    const useStream = cachedHealth?.streaming === false ? false : true;

    const token = await getAccessToken();
    const url = await getGatewayUrl();
    const payload = {
      model: model ?? config?.LLM_MODEL ?? "base",
      messages,
      temperature,
      max_tokens: maxTokens,
      stream: useStream,
    };

    const { response, controller } = await postChatWithRetry({
      url,
      token,
      payload,
      signal,
      timeoutMs: HEADER_TIMEOUT_MS,
    });

    if (!response.ok) {
      const body = await readErrorBody(response);
      throw mapHttpError(response, body);
    }

    if (!useStream) {
      const data = await response.json();
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content === "string" && content.length > 0) {
        yield content;
      }
      return;
    }

    let callerAborted = Boolean(signal?.aborted);
    let idleTimedOut = false;
    const onCallerAbort = () => {
      callerAborted = true;
      controller.abort(signal.reason);
    };
    signal?.addEventListener("abort", onCallerAbort, { once: true });

    const iter = parseSSE(response.body, { signal: controller.signal })[Symbol.asyncIterator]();
    try {
      while (true) {
        let idleTimer;
        let nextResult;
        try {
          idleTimer = setTimeout(() => {
            idleTimedOut = true;
            controller.abort();
          }, IDLE_TIMEOUT_MS);
          nextResult = await iter.next();
        } catch (err) {
          if (callerAborted || signal?.aborted) {
            throw isAbortError(err) ? err : makeAbortError();
          }
          if (idleTimedOut) {
            throw new GatewayDown("The story engine stopped responding.", {
              code: "timeout",
              cause: err,
            });
          }
          if (err instanceof AppError) {
            throw err;
          }
          throw new GatewayDown("Can't reach the story engine.", {
            code: "unreachable",
            cause: err,
          });
        } finally {
          clearTimeout(idleTimer);
        }

        if (nextResult.done) break;
        yield nextResult.value;
      }
    } finally {
      signal?.removeEventListener("abort", onCallerAbort);
      await iter.return?.().catch(() => {});
    }
  }

  async function complete({ messages, model, maxTokens, signal } = {}) {
    if (signal?.aborted) {
      throw makeAbortError();
    }

    const token = await getAccessToken();
    const url = await getGatewayUrl();
    const payload = {
      model: model ?? config?.LLM_MODEL ?? "base",
      messages,
      max_tokens: maxTokens,
      stream: false,
    };

    const { response } = await postChatWithRetry({
      url,
      token,
      payload,
      signal,
      timeoutMs: COMPLETE_TIMEOUT_MS,
    });

    if (!response.ok) {
      const body = await readErrorBody(response);
      throw mapHttpError(response, body);
    }

    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content;
    return typeof content === "string" ? content : "";
  }

  return {
    streamChat,
    complete,
    health,
  };
}

export default createGatewayLlm();
