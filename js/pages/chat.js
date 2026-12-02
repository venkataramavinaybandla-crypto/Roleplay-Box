// Role: Interactive chat page with streaming replies, stop, regenerate, edit, and delete.
// Inputs: Router context ({ params: { id }, navigate, setTitle, signal, config }).
// Output: Chat page DOM node plus pure describeError() and titleFromMessage() helpers.
// Threats: Concurrent generation races, stale DOM after abort, XSS, lost summary sync on delete.
// Stack: ../dom.js, ../slots.js, ../adapters/index.js, ../core/chatPipeline.js, ../core/cardSchema.js, ../components/messageBubble.js, ../components/modal.js

import { clear, el, mount, on } from "../dom.js";
import { fill } from "../slots.js";
import { getAdapter } from "../adapters/index.js";
import { createChatPipeline } from "../core/chatPipeline.js";
import { avatarHue, cardInitials } from "../core/cardSchema.js";
import { createMessageBubble } from "../components/messageBubble.js";
import { confirmModal, openModal } from "../components/modal.js";

export const styles = ["css/components/messageBubble.css", "css/pages/chat.css"];

export function describeError(err) {
  const name = err?.name || "";
  if (name === "GatewayDown") {
    return { message: "Can't reach the story engine. Check that it is running.", retryable: true };
  }
  if (name === "Unauthorized") {
    return { message: "Please sign in again.", retryable: false };
  }
  if (name === "RateLimited") {
    return { message: "Slow down a moment, then try again.", retryable: true };
  }
  if (name === "LlmError") {
    return { message: err.message || "The reply failed.", retryable: true };
  }
  if (name === "ValidationError" && err?.code === "busy") {
    return { message: "Still replying to your last message.", retryable: false };
  }
  return { message: err?.message || "Something went wrong. Please try again.", retryable: true };
}

export function titleFromMessage(text) {
  const firstLine = String(text ?? "").split(/\r?\n/)[0].replace(/\s+/g, " ").trim();
  if (!firstLine) return "New chat";
  if (firstLine.length > 40) return `${firstLine.slice(0, 39).trimEnd()}…`;
  return firstLine;
}

export default async function render(ctx) {
  const db = await getAdapter("db");
  const llm = await getAdapter("llm");
  const storage = await getAdapter("storage");

  let chat;
  try {
    chat = await db.chats.get(ctx.params.id);
  } catch (err) {
    if (err?.code === "not_found") {
      ctx.setTitle("Chat not found");
      return el(
        "section",
        { class: "empty-state" },
        el("h1", null, "Chat not found"),
        el("p", { class: "status-line" }, "This conversation does not exist."),
        el("a", { class: "btn btn--primary", href: "#/chats" }, "Back to Chats"),
      );
    }
    throw err;
  }

  let card;
  let cardDeleted = false;
  try {
    card = await db.characters.get(chat.character_id);
  } catch {
    cardDeleted = true;
    card = { id: chat.character_id, name: "Character", avatar_path: "" };
  }

  const user = await db.auth.getUser();
  const userName = user?.display_name || (user?.email ? user.email.split("@")[0] : "") || "You";
  const avatarUrl = card.avatar_path ? storage.getUrl(card.avatar_path) : "";

  ctx.setTitle(card.name);

  const pipeline = createChatPipeline({ db, llm, config: ctx.config });
  await pipeline.ensureGreeting(chat.id);
  let messages = await db.messages.list(chat.id, { limit: 100 });

  const unsubs = [];
  let generating = false;
  let activeAbort = null;
  const bubbleMap = new Map();

  const titleBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm chat-title-btn" }, chat.title || "New chat");
  const toolbarSlot = el("div", { class: "slot-box" });
  fill("chat.toolbar", toolbarSlot, { chat, card });

  let charHeaderNode;
  if (!cardDeleted) {
    charHeaderNode = el(
      "a",
      { class: "chat-char-link", href: `#/character/${encodeURIComponent(card.id)}` },
      card.name,
    );
  } else {
    charHeaderNode = el("span", { class: "chat-char-deleted" }, `${card.name} (Character was deleted)`);
  }

  let headerAvatar;
  if (avatarUrl) {
    headerAvatar = el("img", { class: "avatar chat-head__avatar", src: avatarUrl, alt: "", width: "32", height: "32" });
  } else {
    headerAvatar = el("span", { class: "msg__initials", "aria-hidden": "true" }, cardInitials(card.name));
    headerAvatar.style.setProperty("--hue", String(avatarHue(card.name)));
  }

  const summaryTextEl = el("p", { class: "status-line" }, chat.summary || "");
  const summaryDetails = el(
    "details",
    { class: "chat-summary card" },
    el("summary", { class: "label" }, "Story so far"),
    summaryTextEl,
  );
  summaryDetails.hidden = !chat.summary;

  const loadEarlierBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm chat-earlier" }, "Load earlier messages");
  loadEarlierBtn.hidden = messages.length < 100;

  const msgList = el("div", {
    class: "msg-list",
    role: "log",
    "aria-live": "polite",
    "aria-relevant": "additions",
    "aria-busy": "false",
  });

  const jumpBtn = el("button", { type: "button", class: "btn btn--secondary btn--sm chat-jump" }, "Jump to latest");
  jumpBtn.hidden = true;

  const textarea = el("textarea", {
    id: "chat-input",
    class: "textarea chat-composer__input",
    rows: "1",
    maxlength: "20000",
    placeholder: "Write as yourself...",
  });
  const counterEl = el("span", { class: "status-line chat-composer__counter" });
  counterEl.hidden = true;
  const sendBtn = el("button", { type: "submit", class: "btn btn--primary" }, "Send");
  sendBtn.disabled = true;

  const stopBtn = el("button", { type: "button", class: "btn btn--secondary" }, "Stop");
  stopBtn.hidden = true;

  function isNearBottom() {
    if (typeof window === "undefined") return true;
    const doc = document.documentElement;
    return doc.scrollHeight - (window.scrollY + window.innerHeight) <= 80;
  }

  function scrollToBottom() {
    if (typeof window !== "undefined") {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "auto" });
    }
    jumpBtn.hidden = true;
  }

  if (typeof window !== "undefined") {
    unsubs.push(
      on(window, "scroll", () => {
        jumpBtn.hidden = isNearBottom();
      }),
    );
  }
  unsubs.push(on(jumpBtn, "click", scrollToBottom));

  function updateComposerState() {
    const len = textarea.value.length;
    if (len > 18000) {
      counterEl.textContent = `${len} / 20000`;
      counterEl.hidden = false;
    } else {
      counterEl.hidden = true;
    }
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 192)}px`;
    sendBtn.disabled = generating || textarea.value.trim().length === 0;
    sendBtn.hidden = generating;
    stopBtn.hidden = !generating;
    msgList.setAttribute("aria-busy", String(generating));
    for (const entry of bubbleMap.values()) {
      entry.setActionsDisabled(generating);
    }
  }

  function refreshRegenerateButtons() {
    const ids = [...bubbleMap.keys()];
    const lastId = ids[ids.length - 1];
    for (const [id, entry] of bubbleMap.entries()) {
      if (entry.regenBtn) {
        entry.regenBtn.hidden = id !== lastId;
      }
    }
  }

  async function refreshSummary() {
    try {
      const fresh = await db.chats.get(chat.id);
      chat = fresh;
      summaryTextEl.textContent = fresh.summary || "";
      summaryDetails.hidden = !fresh.summary;
    } catch {
      // ignore refresh failure
    }
  }

  function buildBubbleFor(msg) {
    const isUser = msg.role === "user";
    const actions = [];
    let regenBtn = null;

    if (isUser) {
      const editBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm" }, "Edit");
      on(editBtn, "click", () => startInlineEdit(msg));
      actions.push(editBtn);
    } else {
      regenBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm" }, "Regenerate");
      on(regenBtn, "click", () => runStream(() => pipeline.regenerate({ chatId: chat.id, signal: activeAbort.signal })));
      actions.push(regenBtn);
    }

    const delBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm" }, "Delete from here");
    on(delBtn, "click", async () => {
      const ok = await confirmModal({
        title: "Delete messages?",
        message: "Delete this message and everything after it?",
        confirmLabel: "Delete",
      });
      if (!ok) return;
      const ids = [...bubbleMap.keys()];
      const idx = ids.indexOf(msg.id);
      const removedIds = idx >= 0 ? ids.slice(idx) : [msg.id];
      await db.messages.removeFrom(chat.id, msg.id);
      if (chat.summary_upto_message_id && removedIds.includes(chat.summary_upto_message_id)) {
        await db.chats.setSummary(chat.id, "", null);
        await refreshSummary();
      }
      removeBubblesFrom(msg.id);
      refreshRegenerateButtons();
    });
    actions.push(delBtn);

    const bubble = createMessageBubble(msg, {
      role: msg.role,
      charName: card.name,
      avatarUrl,
      userName,
      chat,
      actions,
      onErrorRetry: () => runStream(() => pipeline.regenerate({ chatId: chat.id, signal: activeAbort.signal })),
    });
    bubble.regenBtn = regenBtn;
    bubbleMap.set(msg.id, bubble);
    return bubble;
  }

  function removeBubblesFrom(fromId) {
    const keys = [...bubbleMap.keys()];
    const idx = keys.indexOf(fromId);
    if (idx === -1) return;
    for (const id of keys.slice(idx)) {
      bubbleMap.get(id)?.node.remove();
      bubbleMap.delete(id);
    }
  }

  function startInlineEdit(msg) {
    const entry = bubbleMap.get(msg.id);
    if (!entry) return;
    const keys = [...bubbleMap.keys()];
    const hasLater = keys.indexOf(msg.id) < keys.length - 1;

    const editArea = el("textarea", { class: "textarea", maxlength: "20000" });
    editArea.value = msg.content;
    const saveEditBtn = el("button", { type: "button", class: "btn btn--primary btn--sm" }, "Save & resend");
    const cancelEditBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm" }, "Cancel");
    const editorBox = el("div", { class: "stack chat-inline-edit" }, editArea, el("div", { class: "row" }, saveEditBtn, cancelEditBtn));
    entry.node.appendChild(editorBox);
    editArea.focus();

    on(cancelEditBtn, "click", () => editorBox.remove());
    on(saveEditBtn, "click", async () => {
      const nextText = editArea.value.trim();
      if (!nextText) return;
      if (hasLater) {
        const ok = await confirmModal({
          title: "Edit and resend?",
          message: "Editing will remove the replies after this message.",
          confirmLabel: "Save & resend",
        });
        if (!ok) return;
      }
      editorBox.remove();
      await runStream(() =>
        pipeline.editAndResend({
          chatId: chat.id,
          messageId: msg.id,
          text: nextText,
          signal: activeAbort.signal,
        }),
      );
    });
  }

  for (const msg of messages) {
    msgList.appendChild(buildBubbleFor(msg).node);
  }
  refreshRegenerateButtons();

  async function runStream(makeGen, { onUserSaved } = {}) {
    if (generating) return;
    generating = true;
    activeAbort = new AbortController();
    updateComposerState();

    let streamBubble = null;
    let streamText = "";
    let lastUserBubble = null;
    let rafId = null;

    function flushDelta() {
      rafId = null;
      if (streamBubble) {
        streamBubble.setText(streamText);
        if (isNearBottom()) scrollToBottom();
      }
    }

    try {
      for await (const ev of makeGen()) {
        if (ev.type === "removed") {
          removeBubblesFrom(ev.fromMessageId);
        } else if (ev.type === "user_saved") {
          const b = buildBubbleFor(ev.message);
          msgList.appendChild(b.node);
          lastUserBubble = b;
          onUserSaved?.(ev.message);
          if (isNearBottom()) scrollToBottom();
        } else if (ev.type === "delta") {
          if (!streamBubble) {
            streamBubble = createMessageBubble(
              { id: "streaming", role: "assistant", content: "", created_at: new Date().toISOString() },
              { role: "assistant", charName: card.name, avatarUrl, userName, chat },
            );
            streamBubble.setStreaming(true);
            msgList.appendChild(streamBubble.node);
          }
          streamText += ev.text;
          if (!rafId && typeof requestAnimationFrame === "function") {
            rafId = requestAnimationFrame(flushDelta);
          } else if (typeof requestAnimationFrame !== "function") {
            flushDelta();
          }
        } else if (ev.type === "done") {
          if (rafId && typeof cancelAnimationFrame === "function") {
            cancelAnimationFrame(rafId);
            rafId = null;
          }
          const finalBubble = buildBubbleFor(ev.message);
          if (ev.aborted) {
            finalBubble.setState("ok", { note: "Stopped" });
          } else if (ev.interrupted) {
            finalBubble.setState("ok", { note: "Reply was cut off" });
          }
          if (streamBubble) {
            streamBubble.node.replaceWith(finalBubble.node);
          } else {
            msgList.appendChild(finalBubble.node);
          }
          streamBubble = null;
          refreshRegenerateButtons();
          if (isNearBottom()) scrollToBottom();

          if (!ev.aborted && !ev.interrupted) {
            pipeline.whenIdle().then(refreshSummary);
          }
        }
      }
    } catch (err) {
      if (rafId && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      if (streamBubble) streamBubble.node.remove();
      const info = describeError(err);
      const target = lastUserBubble || [...bubbleMap.values()].pop();
      if (target) {
        target.setState("error", info);
      }
    } finally {
      generating = false;
      activeAbort = null;
      updateComposerState();
      refreshRegenerateButtons();
    }
  }

  on(stopBtn, "click", () => activeAbort?.abort());

  on(loadEarlierBtn, "click", async () => {
    const firstId = [...bubbleMap.keys()][0];
    if (!firstId) return;
    loadEarlierBtn.disabled = true;
    const prevHeight = document.documentElement.scrollHeight;
    try {
      const older = await db.messages.list(chat.id, { limit: 100, before: firstId });
      loadEarlierBtn.hidden = older.length < 100;
      const frag = document.createDocumentFragment();
      const newMap = new Map();
      for (const m of older) {
        const b = buildBubbleFor(m);
        newMap.set(m.id, b);
        frag.appendChild(b.node);
      }
      for (const [k, v] of bubbleMap.entries()) newMap.set(k, v);
      bubbleMap.clear();
      for (const [k, v] of newMap.entries()) bubbleMap.set(k, v);
      msgList.prepend(frag);
      const delta = document.documentElement.scrollHeight - prevHeight;
      if (typeof window !== "undefined") window.scrollBy(0, delta);
    } finally {
      loadEarlierBtn.disabled = false;
    }
  });

  on(titleBtn, "click", () => {
    const input = el("input", { id: "rename-chat-input", class: "input", type: "text", maxlength: "120" });
    input.value = chat.title || "";
    const errEl = el("p", { class: "field-error" });
    errEl.hidden = true;
    const saveRenameBtn = el("button", { type: "submit", class: "btn btn--primary" }, "Save");
    const renameForm = el(
      "form",
      { class: "stack" },
      el("div", { class: "field" }, el("label", { class: "label", for: "rename-chat-input" }, "Chat title"), input, errEl),
      el("div", { class: "modal__actions" }, saveRenameBtn),
    );
    const modal = openModal({ title: "Rename chat", content: renameForm });
    on(renameForm, "submit", async (e) => {
      e.preventDefault();
      try {
        const updated = await db.chats.rename(chat.id, input.value);
        chat = updated;
        titleBtn.textContent = updated.title;
        modal.close();
      } catch (err) {
        errEl.textContent = err?.message || "Invalid title.";
        errEl.hidden = false;
      }
    });
  });

  async function submitMessage() {
    const text = textarea.value;
    if (generating || !text.trim()) return;
    const shouldAutoTitle = chat.title === "New chat";
    await runStream(() => pipeline.send({ chatId: chat.id, text, signal: activeAbort.signal }), {
      onUserSaved: async () => {
        textarea.value = "";
        updateComposerState();
        if (shouldAutoTitle) {
          try {
            const renamed = await db.chats.rename(chat.id, titleFromMessage(text));
            chat = renamed;
            titleBtn.textContent = renamed.title;
          } catch {
            // ignore auto-title error
          }
        }
      },
    });
  }

  on(textarea, "input", updateComposerState);
  on(textarea, "keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submitMessage();
    }
  });

  const composer = el(
    "form",
    { class: "composer chat-composer" },
    el("label", { class: "sr-only", for: "chat-input" }, "Message"),
    textarea,
    el("div", { class: "row chat-composer__bar" }, counterEl, sendBtn, stopBtn),
  );
  on(composer, "submit", (e) => {
    e.preventDefault();
    submitMessage();
  });

  ctx.signal?.addEventListener(
    "abort",
    () => {
      activeAbort?.abort();
      for (const unsub of unsubs) unsub();
    },
    { once: true },
  );

  return el(
    "section",
    { class: "chat-layout" },
    el(
      "header",
      { class: "chat-head card" },
      el("a", { class: "btn btn--ghost btn--sm", href: "#/chats" }, "Chats"),
      el("div", { class: "row chat-head__who" }, headerAvatar, charHeaderNode),
      titleBtn,
      toolbarSlot,
    ),
    summaryDetails,
    loadEarlierBtn,
    msgList,
    jumpBtn,
    composer,
  );
}
