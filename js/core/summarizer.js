// Role: Rolling summary threshold checks, message selection, prompt construction, and cleanup.
// Inputs: Message counts, unsummarized messages[], previous summary, card, and raw LLM output.
// Output: Summary trigger boolean, { toSummarize, keep }, { request, uptoMessageId, count }, clean text.
// Threats: Oversized transcripts, lost uptoMessageId alignment, leaked think tags or code fences.
// Stack: ./promptBuilder.js

import { resolveMacros } from "./promptBuilder.js";

const MAX_MSG_CHARS = 1500;
const MAX_SUMMARY_CHARS = 3000;

export function shouldSummarize({ unsummarizedCount, trigger } = {}) {
  return Number(unsummarizedCount) > Number(trigger);
}

export function selectForSummary(unsummarized = [], keepRecent = 0) {
  const list = Array.isArray(unsummarized) ? unsummarized : [];
  const keepCount = Math.max(0, Number(keepRecent) || 0);
  if (list.length <= keepCount) {
    return { toSummarize: [], keep: [...list] };
  }
  const cut = keepCount === 0 ? list.length : list.length - keepCount;
  return {
    toSummarize: list.slice(0, cut),
    keep: list.slice(cut),
  };
}

export function buildSummaryRequest({
  card = {},
  userName = "User",
  previousSummary = "",
  messages = [],
  maxWords = 250,
  maxTranscriptChars = 12000,
} = {}) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return null;
  }

  const charName = card?.name || "Character";
  const uName = userName || "User";
  const lines = [];
  let charTotal = 0;
  let uptoMessageId = null;

  for (const msg of messages) {
    const speaker = msg.role === "assistant" ? charName : uName;
    const body = resolveMacros(String(msg.content ?? ""), charName, uName).slice(0, MAX_MSG_CHARS);
    let line = `${speaker}: ${body}`;
    const sepLen = lines.length > 0 ? 1 : 0;

    if (lines.length > 0 && charTotal + sepLen + line.length > maxTranscriptChars) {
      break;
    }
    if (lines.length === 0 && line.length > maxTranscriptChars) {
      line = line.slice(0, maxTranscriptChars);
    }

    lines.push(line);
    charTotal += sepLen + line.length;
    uptoMessageId = msg.id;
  }

  const systemContent = [
    "Maintain a faithful running summary of a roleplay conversation.",
    "Preserve names, established facts, relationships, promises, open plot threads, the current scene, and emotional state.",
    "Write in third person, past tense, merging new events cleanly with the previous summary.",
    `Keep the summary at most ${maxWords} words and output only the summary text.`,
  ].join(" ");

  const prev = typeof previousSummary === "string" && previousSummary.trim() ? previousSummary.trim() : "none";
  const userContent = `Previous summary:\n${prev}\n\nNew messages:\n${lines.join("\n")}`;

  return {
    request: [
      { role: "system", content: systemContent },
      { role: "user", content: userContent },
    ],
    uptoMessageId,
    count: lines.length,
  };
}

export function cleanSummary(text) {
  if (typeof text !== "string") return null;
  const cleaned = text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/gi, "")
    .replace(/```[a-zA-Z0-9_-]*\n?/g, "")
    .replace(/```/g, "")
    .trim()
    .slice(0, MAX_SUMMARY_CHARS)
    .trim();

  return cleaned.length > 0 ? cleaned : null;
}
