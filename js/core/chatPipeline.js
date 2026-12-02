// Role: Orchestrates chat greeting, send, regenerate, editAndResend, and background summaries.
// Inputs: Composed db adapter, llm adapter, config, chatId, user text, and AbortSignal.
// Output: Async generators yielding user_saved/removed/delta/done events, plus ensureGreeting/whenIdle.
// Threats: Concurrent generation races, leaked think blocks, lost partial replies, summary drift.
// Stack: ../errors.js, ./promptBuilder.js, ./summarizer.js

import { LlmError, ValidationError } from "../errors.js";
import { buildPrompt, resolveMacros } from "./promptBuilder.js";
import {
  buildSummaryRequest,
  cleanSummary,
  selectForSummary,
  shouldSummarize,
} from "./summarizer.js";

export const GEN_DEFAULTS = Object.freeze({ temperature: 0.85, maxTokens: 512 });

const MAX_USER_TEXT = 20000;
const OPEN_TAG = "<think>";
const CLOSE_TAG = "</think>";

function trailingPrefixLen(str, tag) {
  const max = Math.min(str.length, tag.length - 1);
  for (let len = max; len > 0; len--) {
    if (tag.startsWith(str.slice(-len).toLowerCase())) return len;
  }
  return 0;
}

export function stripThinking() {
  let inThink = false;
  let carry = "";

  return {
    push(chunk) {
      let buf = carry + String(chunk ?? "");
      carry = "";
      let out = "";

      while (buf.length > 0) {
        const lower = buf.toLowerCase();
        if (!inThink) {
          const idx = lower.indexOf(OPEN_TAG);
          if (idx !== -1) {
            out += buf.slice(0, idx);
            buf = buf.slice(idx + OPEN_TAG.length);
            inThink = true;
          } else {
            const keep = trailingPrefixLen(buf, OPEN_TAG);
            out += buf.slice(0, buf.length - keep);
            carry = buf.slice(buf.length - keep);
            break;
          }
        } else {
          const idx = lower.indexOf(CLOSE_TAG);
          if (idx !== -1) {
            buf = buf.slice(idx + CLOSE_TAG.length);
            inThink = false;
          } else {
            const keep = trailingPrefixLen(buf, CLOSE_TAG);
            carry = buf.slice(buf.length - keep);
            break;
          }
        }
      }
      return out;
    },
    flush() {
      if (inThink) {
        carry = "";
        inThink = false;
        return "";
      }
      const out = carry;
      carry = "";
      return out;
    },
  };
}

function validateUserText(text) {
  if (typeof text !== "string" || text.trim() === "" || text.length > MAX_USER_TEXT) {
    throw new ValidationError(`Message must be 1 to ${MAX_USER_TEXT} characters`);
  }
}

export function createChatPipeline({ db, llm, config } = {}) {
  const activeLocks = new Set();
  const greetingLocks = new Map();
  const summaryLocks = new Set();
  const pendingBg = new Set();

  async function loadContext(chatId) {
    const chat = await db.chats.get(chatId);
    let card;
    try {
      card = await db.characters.get(chat.character_id);
    } catch {
      card = { name: "Character", persona: "" };
    }
    const user = await db.auth.getUser();
    const userName =
      user?.display_name || (user?.email ? user.email.split("@")[0] : "") || "User";
    const memories = await db.memories.list(chatId);
    const trigger = config?.SUMMARY_TRIGGER_MESSAGES ?? 24;
    const messages = await db.messages.list(chatId, { limit: 2 * trigger });
    const uptoIdx = chat.summary_upto_message_id
      ? messages.findIndex((m) => m.id === chat.summary_upto_message_id)
      : -1;
    const unsummarized = uptoIdx >= 0 ? messages.slice(uptoIdx + 1) : messages;
    return { chat, card, userName, memories, messages, unsummarized };
  }

  async function invalidateSummaryIfNeeded(chat, messages, firstRemovedId) {
    if (!chat.summary_upto_message_id) return;
    const uptoIdx = messages.findIndex((m) => m.id === chat.summary_upto_message_id);
    const remIdx = messages.findIndex((m) => m.id === firstRemovedId);
    if (uptoIdx !== -1 && remIdx !== -1 && uptoIdx >= remIdx) {
      await db.chats.setSummary(chat.id, "", null);
    }
  }

  function maybeSummarize(chatId) {
    if (summaryLocks.has(chatId)) return;
    summaryLocks.add(chatId);
    const p = (async () => {
      try {
        const ctx = await loadContext(chatId);
        const trigger = config?.SUMMARY_TRIGGER_MESSAGES ?? 24;
        const keepRecent = config?.KEEP_RECENT_MESSAGES ?? 12;
        if (!shouldSummarize({ unsummarizedCount: ctx.unsummarized.length, trigger })) return;
        const { toSummarize } = selectForSummary(ctx.unsummarized, keepRecent);
        const built = buildSummaryRequest({
          card: ctx.card,
          userName: ctx.userName,
          previousSummary: ctx.chat.summary,
          messages: toSummarize,
        });
        if (!built) return;
        const raw = await llm.complete({
          messages: built.request,
          model: config?.LLM_MODEL,
          maxTokens: 400,
        });
        const cleaned = cleanSummary(raw);
        if (cleaned) {
          await db.chats.setSummary(chatId, cleaned, built.uptoMessageId);
        }
      } catch (err) {
        console.warn("Auto-summary failed:", err);
      } finally {
        summaryLocks.delete(chatId);
        pendingBg.delete(p);
      }
    })();
    pendingBg.add(p);
  }

  async function* streamAndSave({ chatId, promptMessages, signal }) {
    const filter = stripThinking();
    let fullText = "";

    try {
      for await (const chunk of llm.streamChat({
        messages: promptMessages,
        model: config?.LLM_MODEL,
        signal,
        ...GEN_DEFAULTS,
      })) {
        const clean = filter.push(chunk);
        if (clean) {
          fullText += clean;
          yield { type: "delta", text: clean };
        }
      }
      const tail = filter.flush();
      if (tail) {
        fullText += tail;
        yield { type: "delta", text: tail };
      }

      const finalText = fullText.trim();
      if (!finalText) {
        throw new LlmError("empty reply");
      }
      const saved = await db.messages.add(chatId, "assistant", finalText);
      yield { type: "done", message: saved };
      maybeSummarize(chatId);
    } catch (err) {
      const partial = fullText.trim();
      if (err?.name === "AbortError") {
        if (partial) {
          const saved = await db.messages.add(chatId, "assistant", partial);
          yield { type: "done", message: saved, aborted: true };
        }
        return;
      }
      if (partial) {
        const saved = await db.messages.add(chatId, "assistant", partial);
        yield { type: "done", message: saved, interrupted: true, error: err };
        return;
      }
      throw err;
    }
  }

  async function ensureGreeting(chatId) {
    if (greetingLocks.has(chatId)) {
      return greetingLocks.get(chatId);
    }
    const promise = (async () => {
      const ctx = await loadContext(chatId);
      if (ctx.messages.length > 0 || !ctx.card?.greeting?.trim()) {
        return null;
      }
      const text = resolveMacros(
        ctx.card.greeting.trim(),
        ctx.card.name || "Character",
        ctx.userName,
      );
      return db.messages.add(chatId, "assistant", text);
    })().finally(() => {
      greetingLocks.delete(chatId);
    });
    greetingLocks.set(chatId, promise);
    return promise;
  }

  async function* send({ chatId, text, signal }) {
    validateUserText(text);
    if (activeLocks.has(chatId)) {
      throw new ValidationError("Chat generation already in progress", { code: "busy" });
    }
    activeLocks.add(chatId);
    try {
      const ctx = await loadContext(chatId);
      const promptMessages = buildPrompt({
        card: ctx.card,
        userName: ctx.userName,
        summary: ctx.chat.summary,
        memories: ctx.memories,
        recent: ctx.unsummarized,
        userMessage: text,
        tokenBudget: config?.CONTEXT_TOKEN_BUDGET ?? 3000,
      });
      const userMsg = await db.messages.add(chatId, "user", text);
      yield { type: "user_saved", message: userMsg };
      yield* streamAndSave({ chatId, promptMessages, signal });
    } finally {
      activeLocks.delete(chatId);
    }
  }

  async function* regenerate({ chatId, signal }) {
    if (activeLocks.has(chatId)) {
      throw new ValidationError("Chat generation already in progress", { code: "busy" });
    }
    activeLocks.add(chatId);
    try {
      let ctx = await loadContext(chatId);
      const msgs = ctx.messages;
      if (msgs.length > 0 && msgs[msgs.length - 1].role === "assistant") {
        const lastAssistant = msgs[msgs.length - 1];
        await invalidateSummaryIfNeeded(ctx.chat, msgs, lastAssistant.id);
        await db.messages.removeFrom(chatId, lastAssistant.id);
        yield { type: "removed", fromMessageId: lastAssistant.id };
        ctx = await loadContext(chatId);
      }

      if (ctx.messages.length === 0 || ctx.messages[ctx.messages.length - 1].role !== "user") {
        throw new ValidationError("No user message available to regenerate from");
      }

      const lastUser = ctx.messages[ctx.messages.length - 1];
      const recentBefore = ctx.unsummarized.filter((m) => m.id !== lastUser.id);
      const promptMessages = buildPrompt({
        card: ctx.card,
        userName: ctx.userName,
        summary: ctx.chat.summary,
        memories: ctx.memories,
        recent: recentBefore,
        userMessage: lastUser.content,
        tokenBudget: config?.CONTEXT_TOKEN_BUDGET ?? 3000,
      });
      yield* streamAndSave({ chatId, promptMessages, signal });
    } finally {
      activeLocks.delete(chatId);
    }
  }

  async function* editAndResend({ chatId, messageId, text, signal }) {
    validateUserText(text);
    if (activeLocks.has(chatId)) {
      throw new ValidationError("Chat generation already in progress", { code: "busy" });
    }
    activeLocks.add(chatId);
    try {
      let ctx = await loadContext(chatId);
      const target = ctx.messages.find((m) => m.id === messageId);
      if (!target || target.role !== "user") {
        throw new ValidationError("Target message must be a user message in this chat");
      }
      await invalidateSummaryIfNeeded(ctx.chat, ctx.messages, messageId);
      await db.messages.removeFrom(chatId, messageId);
      yield { type: "removed", fromMessageId: messageId };

      ctx = await loadContext(chatId);
      const promptMessages = buildPrompt({
        card: ctx.card,
        userName: ctx.userName,
        summary: ctx.chat.summary,
        memories: ctx.memories,
        recent: ctx.unsummarized,
        userMessage: text,
        tokenBudget: config?.CONTEXT_TOKEN_BUDGET ?? 3000,
      });
      const userMsg = await db.messages.add(chatId, "user", text);
      yield { type: "user_saved", message: userMsg };
      yield* streamAndSave({ chatId, promptMessages, signal });
    } finally {
      activeLocks.delete(chatId);
    }
  }

  async function whenIdle() {
    while (pendingBg.size > 0) {
      await Promise.all([...pendingBg]);
    }
  }

  return { ensureGreeting, send, regenerate, editAndResend, whenIdle };
}
