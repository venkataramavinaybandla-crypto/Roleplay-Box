// Role: Parses OpenAI-compatible SSE streams into text deltas with UTF-8 and abort support.
// Inputs: ReadableStream or async iterable of Uint8Array/string, plus optional AbortSignal.
// Output: AsyncGenerator<string> of delta text chunks and pure extractDelta(obj) helper.
// Threats: Split multi-byte UTF-8, split JSON frames, hung streams on abort, leaked reader locks.
// Stack: ../errors.js

import { LlmError } from "../errors.js";

export function extractDelta(obj) {
  if (!obj || typeof obj !== "object") return "";
  if (obj.error) {
    const msg = typeof obj.error === "string" ? obj.error : obj.error.message || "LLM stream error";
    throw new LlmError(msg);
  }
  const content = obj.choices?.[0]?.delta?.content;
  return typeof content === "string" && content.length > 0 ? content : "";
}

async function* iterateSource(source, signal) {
  if (source && typeof source.getReader === "function") {
    const reader = source.getReader();
    let abortReject = null;
    const onAbort = () => {
      abortReject?.(new DOMException("Aborted", "AbortError"));
      reader.cancel().catch(() => {});
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      while (true) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const abortPromise = signal
          ? new Promise((_, reject) => {
              abortReject = reject;
            })
          : null;
        const result = abortPromise
          ? await Promise.race([reader.read(), abortPromise])
          : await reader.read();
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        if (result.done) break;
        yield result.value;
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      try {
        reader.releaseLock();
      } catch {
        // already released
      }
    }
    return;
  }

  for await (const chunk of source) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    yield chunk;
  }
}

export async function* parseSSE(source, { signal } = {}) {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let dataLines = [];

  function flushEvent() {
    if (dataLines.length === 0) return { done: false, delta: "" };
    const payload = dataLines.join("\n");
    dataLines = [];
    if (payload === "[DONE]") return { done: true, delta: "" };
    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch (err) {
      throw new LlmError("Invalid SSE JSON frame", { code: "bad_frame", cause: err });
    }
    return { done: false, delta: extractDelta(parsed) };
  }

  function processLine(rawLine) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "") {
      return flushEvent();
    }
    if (line.startsWith(":")) {
      return { done: false, delta: "" };
    }
    if (line.startsWith("data:")) {
      let val = line.slice(5);
      if (val.startsWith(" ")) val = val.slice(1);
      dataLines.push(val);
    }
    return { done: false, delta: "" };
  }

  for await (const chunk of iterateSource(source, signal)) {
    const text = typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    buffer += text;
    let idx;
    while ((idx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      const res = processLine(line);
      if (res.done) return;
      if (res.delta) yield res.delta;
    }
  }

  buffer += decoder.decode();
  if (buffer.length > 0) {
    const res = processLine(buffer);
    if (res.done) return;
    if (res.delta) yield res.delta;
  }

  const finalRes = flushEvent();
  if (finalRes.delta) yield finalRes.delta;
}
