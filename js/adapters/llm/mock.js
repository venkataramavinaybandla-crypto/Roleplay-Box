// Role: Deterministic mock LLM adapter for offline testing and UI development.
// Inputs: Messages array, model name, temperature, maxTokens, and optional AbortSignal.
// Output: AsyncGenerator<string> of word chunks, complete() string, and health() status.
// Threats: Unvalidated message arrays, ignored AbortSignal, non-deterministic test output.
// Stack: ../../errors.js

import { LlmError, ValidationError } from "../../errors.js";

const VALID_ROLES = new Set(["system", "user", "assistant"]);

function validateMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new ValidationError("messages must be a non-empty array");
  }
  for (const msg of messages) {
    if (!msg || typeof msg !== "object" || !VALID_ROLES.has(msg.role) || typeof msg.content !== "string") {
      throw new ValidationError("Each message must have a valid role and string content");
    }
  }
}

function getLastUserContent(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") return messages[i].content;
  }
  return "";
}

function buildReply(lastUserText) {
  if (lastUserText.includes("/long")) {
    const base =
      "The lantern flickers along the stone archway as our story unfolds through quiet corridors, distant bells, and careful footsteps across the courtyard.";
    return Array.from({ length: 13 }, () => base).join(" ");
  }
  const topic = lastUserText.trim().slice(0, 60) || "your arrival";
  return `I lean against the carved wooden railing and listen closely to what you said about "${topic}". Around us, the evening air settles over the quiet room, carrying the faint scent of rain and old parchment while I wait to see what step you choose to take next in this story.`;
}

function sleep(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function* generateChunks(lastUserText, signal) {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
  if (lastUserText.includes("/fail")) {
    throw new LlmError("Mock LLM simulated failure");
  }
  const delayMs = lastUserText.includes("/slow") ? 120 : 15;
  const words = buildReply(lastUserText).split(" ");
  for (let i = 0; i < words.length; i++) {
    await sleep(delayMs, signal);
    yield i < words.length - 1 ? `${words[i]} ` : words[i];
  }
}

export default {
  streamChat({ messages, signal } = {}) {
    validateMessages(messages);
    const lastUserText = getLastUserContent(messages);
    return generateChunks(lastUserText, signal);
  },

  async complete({ messages, signal } = {}) {
    let out = "";
    for await (const chunk of this.streamChat({ messages, signal })) {
      out += chunk;
    }
    return out;
  },

  async health() {
    return {
      ok: true,
      models: ["base", "tenglish", "mock"],
      capabilities: { text: true, tts: false, image: false },
    };
  },
};
