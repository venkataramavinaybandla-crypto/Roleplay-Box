// Role: Deterministic prompt builder with macro resolution and ordered token-budget shedding.
// Inputs: Character card, userName, summary, memories, recent history, userMessage, tokenBudget.
// Output: Chat messages[] and metadata ({ estimatedTokens, droppedRecent, shed, truncatedUserMessage }).
// Threats: Token budget overflow, dropped user message, leaked unknown macros, unstable ordering.
// Stack: ES module (no external imports)

export const PER_MESSAGE_OVERHEAD = 4;

export const ROLEPLAY_DIRECTIVE =
  "You are {{char}}. Stay in character at all times and reply only as {{char}}, never as an AI or assistant. Write natural, immersive dialogue and action, keep replies concise (one to three short paragraphs) unless the scene needs more, and never speak or act for {{user}}. Keep all content suitable for a general audience.";

export function estimateTokens(text) {
  return Math.ceil(String(text ?? "").length / 4);
}

export function resolveMacros(text, charName, userName) {
  const cName = String(charName || "Character");
  const uName = String(userName || "User");
  return String(text ?? "")
    .replace(/\{\{char\}\}/gi, cName)
    .replace(/\{\{user\}\}/gi, uName);
}

export function buildPromptWithMeta({
  card = {},
  userName = "User",
  summary = "",
  memories = [],
  recent = [],
  userMessage = "",
  tokenBudget = 3000,
} = {}) {
  const charName = card?.name || "Character";
  const uName = userName || "User";
  const r = (t) => resolveMacros(t, charName, uName);

  const directive = r(ROLEPLAY_DIRECTIVE);
  const charHeader = card?.tagline
    ? `Character: ${charName} — ${r(card.tagline)}`
    : `Character: ${charName}`;

  let personaText = card?.persona ? r(card.persona).trim() : "";
  let scenarioText = card?.scenario ? r(card.scenario).trim() : "";
  let exampleText = card?.example_dialogue ? r(card.example_dialogue).trim() : "";
  let summaryText = summary ? r(summary).trim() : "";
  const memoryItems = (Array.isArray(memories) ? memories : [])
    .map((m) => (typeof m === "string" ? m : m?.text || ""))
    .map((t) => r(t).trim())
    .filter(Boolean);

  const recentMsgs = (Array.isArray(recent) ? recent : []).map((m) => ({
    role: m.role,
    content: String(m.content ?? ""),
  }));
  let userMsg = String(userMessage ?? "");

  function composeSystem() {
    const parts = [directive, charHeader];
    if (personaText) parts.push(`Persona:\n${personaText}`);
    if (scenarioText) parts.push(`Scenario:\n${scenarioText}`);
    if (exampleText) parts.push(`Example dialogue:\n${exampleText}`);
    if (summaryText) parts.push(`Story so far:\n${summaryText}`);
    if (memoryItems.length > 0) {
      parts.push(`Things to remember:\n${memoryItems.map((m) => `- ${m}`).join("\n")}`);
    }
    return parts.join("\n\n");
  }

  function totalEstimate() {
    let total = estimateTokens(composeSystem()) + PER_MESSAGE_OVERHEAD;
    for (const m of recentMsgs) {
      total += estimateTokens(m.content) + PER_MESSAGE_OVERHEAD;
    }
    total += estimateTokens(userMsg) + PER_MESSAGE_OVERHEAD;
    return total;
  }

  const shed = [];
  let droppedRecent = 0;
  let truncatedUserMessage = false;

  if (totalEstimate() > tokenBudget && exampleText) {
    exampleText = "";
    shed.push("example_dialogue");
  }

  while (totalEstimate() > tokenBudget && memoryItems.length > 0) {
    memoryItems.shift();
    shed.push("memory");
  }

  while (totalEstimate() > tokenBudget && recentMsgs.length > 0) {
    recentMsgs.shift();
    droppedRecent++;
    shed.push("recent");
  }

  if (totalEstimate() > tokenBudget && summaryText) {
    const excessChars = (totalEstimate() - tokenBudget) * 4;
    summaryText = excessChars >= summaryText.length ? "" : summaryText.slice(excessChars).trimStart();
    shed.push("summary");
  }

  if (totalEstimate() > tokenBudget && scenarioText) {
    const excessChars = (totalEstimate() - tokenBudget) * 4;
    scenarioText =
      excessChars >= scenarioText.length ? "" : scenarioText.slice(0, scenarioText.length - excessChars).trimEnd();
    shed.push("scenario");
  }

  if (totalEstimate() > tokenBudget && personaText.length > 200) {
    const excessChars = (totalEstimate() - tokenBudget) * 4;
    const targetLen = Math.max(200, personaText.length - excessChars);
    personaText = personaText.slice(0, targetLen).trimEnd();
    shed.push("persona");
  }

  if (totalEstimate() > tokenBudget && userMsg.length > 0) {
    const excessChars = (totalEstimate() - tokenBudget) * 4;
    const targetLen = Math.max(0, userMsg.length - excessChars);
    userMsg = userMsg.slice(0, targetLen);
    truncatedUserMessage = true;
    shed.push("user_message");
  }

  const messages = [
    { role: "system", content: composeSystem() },
    ...recentMsgs,
    { role: "user", content: userMsg },
  ];

  return {
    messages,
    meta: {
      estimatedTokens: totalEstimate(),
      droppedRecent,
      shed,
      truncatedUserMessage,
    },
  };
}

export function buildPrompt(args) {
  return buildPromptWithMeta(args).messages;
}
