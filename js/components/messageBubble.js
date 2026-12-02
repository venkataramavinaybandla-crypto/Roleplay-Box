// Role: Presentational chat message bubble with safe inline formatting, copy, and action slots.
// Inputs: Message object, role/name/avatar options, built-in actions, and error retry callback.
// Output: Bubble DOM node and imperative updaters (setText, setState, setActionsDisabled, setStreaming).
// Threats: HTML injection via angle brackets, full DOM thrash during streaming, clipped focus rings.
// Stack: ../dom.js, ../slots.js, ../core/cardSchema.js, ../core/promptBuilder.js

import { clear, el, mount, on } from "../dom.js";
import { fill } from "../slots.js";
import { avatarHue, cardInitials } from "../core/cardSchema.js";
import { resolveMacros } from "../core/promptBuilder.js";

export const styles = ["css/components/messageBubble.css"];

function tokenizeLine(line) {
  const tokens = [];
  let plain = "";
  let i = 0;

  function flushPlain() {
    if (plain) {
      tokens.push({ type: "text", value: plain });
      plain = "";
    }
  }

  while (i < line.length) {
    if (line[i] === "*" && line[i + 1] === "*") {
      const close = line.indexOf("**", i + 2);
      if (close > i + 2) {
        flushPlain();
        tokens.push({ type: "strong", value: line.slice(i + 2, close) });
        i = close + 2;
        continue;
      }
      plain += "**";
      i += 2;
      continue;
    }
    if (line[i] === "*") {
      const close = line.indexOf("*", i + 1);
      if (close > i + 1) {
        flushPlain();
        tokens.push({ type: "em", value: line.slice(i + 1, close) });
        i = close + 1;
        continue;
      }
      plain += "*";
      i += 1;
      continue;
    }
    plain += line[i];
    i += 1;
  }
  flushPlain();
  return tokens;
}

export function parseInline(text, { charName = "Character", userName = "User" } = {}) {
  const resolved = resolveMacros(String(text ?? ""), charName, userName).replace(/\r\n/g, "\n");
  const lines = resolved.split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) out.push({ type: "br" });
    if (lines[i].length > 0) {
      out.push(...tokenizeLine(lines[i]));
    }
  }
  return out;
}

function renderTokensInto(p, tokens) {
  for (const tok of tokens) {
    if (tok.type === "br") {
      p.appendChild(el("br"));
    } else if (tok.type === "strong") {
      p.appendChild(el("strong", null, tok.value));
    } else if (tok.type === "em") {
      p.appendChild(el("em", null, tok.value));
    } else {
      p.appendChild(document.createTextNode(tok.value));
    }
  }
}

function formatShortTime(iso) {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return { short: "", full: "" };
  return {
    short: d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    full: d.toLocaleString(),
  };
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = el("textarea", { class: "sr-only", tabindex: "-1" });
  ta.value = text;
  document.body.appendChild(ta);
  ta.select();
  document.execCommand("copy");
  ta.remove();
}

export function createMessageBubble(
  message,
  {
    role,
    charName = "Character",
    avatarUrl = "",
    userName = "You",
    chat = null,
    actions = [],
    onErrorRetry,
  } = {},
) {
  const msgRole = role || message?.role || "assistant";
  const isUser = msgRole === "user";
  let currentText = String(message?.content ?? "");

  let avatarNode = null;
  if (!isUser) {
    if (avatarUrl) {
      avatarNode = el("img", { class: "msg__avatar", src: avatarUrl, alt: "", width: "32", height: "32" });
    } else {
      avatarNode = el("span", { class: "msg__initials", "aria-hidden": "true" }, cardInitials(charName));
      avatarNode.style.setProperty("--hue", String(avatarHue(charName)));
    }
  }

  const timeInfo = formatShortTime(message?.created_at);
  const timeEl = el("time", { class: "msg__time", title: timeInfo.full }, timeInfo.short);
  const speakerLabel = el("span", { class: "sr-only" }, isUser ? "You said: " : `${charName} said: `);
  const bodyEl = el("div", { class: "msg__body" });
  const noteEl = el("p", { class: "status-line msg__note" });
  noteEl.hidden = true;

  const errorEl = el("div", { class: "msg__error", role: "alert" });
  errorEl.hidden = true;

  const copyBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm" }, "Copy");
  let copyTimer = null;
  on(copyBtn, "click", async () => {
    try {
      await copyText(currentText);
      copyBtn.textContent = "Copied";
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copyBtn.textContent = "Copy";
      }, 1500);
    } catch {
      copyBtn.textContent = "Copy failed";
    }
  });

  const slotContainer = el("div", { class: "slot-box msg__slot" });
  const actionRow = el("div", { class: "msg__actions" }, ...actions, copyBtn, slotContainer);
  fill("message.actions", slotContainer, { message, role: msgRole, chat });

  const article = el(
    "article",
    {
      class: `msg ${isUser ? "msg--user" : "msg--assistant"}`,
      "data-message-id": message?.id || "",
    },
    el(
      "div",
      { class: "msg__head" },
      avatarNode,
      el("span", { class: "msg__author" }, isUser ? userName : charName),
      timeEl,
    ),
    speakerLabel,
    bodyEl,
    noteEl,
    errorEl,
    actionRow,
  );

  let lastParagraphs = [];

  function setText(text) {
    currentText = String(text ?? "");
    const resolved = resolveMacros(currentText, charName, userName).replace(/\r\n/g, "\n");
    const rawParas = resolved.split(/\n\s*\n/);

    if (rawParas.length === lastParagraphs.length && bodyEl.children.length === rawParas.length && rawParas.length > 0) {
      const lastIdx = rawParas.length - 1;
      if (rawParas[lastIdx] !== lastParagraphs[lastIdx]) {
        const lastP = bodyEl.children[lastIdx];
        clear(lastP);
        renderTokensInto(lastP, parseInline(rawParas[lastIdx], { charName, userName }));
      }
      lastParagraphs = rawParas;
      return;
    }

    clear(bodyEl);
    for (const para of rawParas) {
      const p = el("p", { class: "msg__para" });
      renderTokensInto(p, parseInline(para, { charName, userName }));
      bodyEl.appendChild(p);
    }
    lastParagraphs = rawParas;
  }

  function setStreaming(active) {
    article.classList.toggle("is-streaming", Boolean(active));
  }

  function setActionsDisabled(disabled) {
    for (const btn of actionRow.querySelectorAll("button")) {
      if (btn !== copyBtn) btn.disabled = Boolean(disabled);
    }
  }

  function setState(state, info = {}) {
    article.classList.toggle("is-error", state === "error");
    if (state === "error") {
      clear(errorEl);
      mount(errorEl, el("span", { class: "field-error" }, info.message || "Reply failed."));
      if (info.retryable && typeof onErrorRetry === "function") {
        const retryBtn = el("button", { type: "button", class: "btn btn--secondary btn--sm" }, "Retry");
        on(retryBtn, "click", onErrorRetry);
        errorEl.appendChild(retryBtn);
      }
      errorEl.hidden = false;
    } else {
      errorEl.hidden = true;
      clear(errorEl);
    }
    if (info.note) {
      noteEl.textContent = info.note;
      noteEl.hidden = false;
    } else if (state !== "error") {
      noteEl.hidden = true;
    }
  }

  setText(currentText);

  return { node: article, setText, setState, setActionsDisabled, setStreaming };
}
