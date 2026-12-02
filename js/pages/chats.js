// Role: Chat list page showing user conversations with search, rename, and delete actions.
// Inputs: Router context ({ signal }).
// Output: Chats section DOM node; exports title and styles[].
// Threats: N+1 message reads, stale list after delete/rename, horizontal overflow on mobile.
// Stack: ../dom.js, ../adapters/index.js, ../core/cardSchema.js, ../components/modal.js

import { clear, el, mount, on } from "../dom.js";
import { getAdapter } from "../adapters/index.js";
import { avatarHue, cardInitials } from "../core/cardSchema.js";
import { confirmModal, openModal } from "../components/modal.js";

export const title = "Chats";
export const styles = ["css/pages/chats.css"];

function relativeTime(iso) {
  const ts = Date.parse(iso || "");
  if (Number.isNaN(ts)) return { rel: "", full: "" };
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  let rel = "just now";
  if (diffSec >= 86400) rel = `${Math.floor(diffSec / 86400)}d ago`;
  else if (diffSec >= 3600) rel = `${Math.floor(diffSec / 3600)}h ago`;
  else if (diffSec >= 60) rel = `${Math.floor(diffSec / 60)}m ago`;
  return { rel, full: new Date(ts).toLocaleString() };
}

export default async function render(ctx) {
  const searchInput = el("input", {
    id: "chats-search",
    class: "input",
    type: "search",
    placeholder: "Search by chat title or character",
  });
  const countLine = el("p", { class: "status-line", "aria-live": "polite" }, "Loading chats...");
  const listWrap = el("div", { class: "stack" });

  const page = el(
    "section",
    { class: "stack" },
    el(
      "header",
      { class: "page-head" },
      el("h1", null, "Chats"),
      el("p", { class: "status-line" }, "Resume a story or start a new one from Explore."),
    ),
    el("div", { class: "field" }, el("label", { class: "label", for: "chats-search" }, "Search chats"), searchInput),
    countLine,
    listWrap,
  );

  let rowsData = [];
  let storage = null;
  let db = null;
  let debounceTimer = null;

  function renderRows() {
    clear(listWrap);
    if (rowsData.length === 0) {
      countLine.textContent = "0 chats";
      mount(
        listWrap,
        el(
          "div",
          { class: "empty-state" },
          el("h2", null, "No chats yet"),
          el("p", { class: "status-line" }, "Pick a character in Explore to begin your first conversation."),
          el("a", { class: "btn btn--primary", href: "#/explore" }, "Explore characters"),
        ),
      );
      return;
    }

    const q = searchInput.value.trim().toLowerCase();
    const filtered = rowsData.filter(
      (r) =>
        !q ||
        (r.chat.title || "").toLowerCase().includes(q) ||
        r.charName.toLowerCase().includes(q),
    );

    countLine.textContent = `${filtered.length} ${filtered.length === 1 ? "chat" : "chats"}`;
    if (filtered.length === 0) {
      mount(
        listWrap,
        el(
          "div",
          { class: "empty-state" },
          el("p", { class: "status-line" }, "No chats match your search."),
        ),
      );
      return;
    }

    for (const item of filtered) {
      const { chat, charName, avatarPath } = item;
      const avatarUrl = avatarPath && storage ? storage.getUrl(avatarPath) : "";
      let avatarNode;
      if (avatarUrl) {
        avatarNode = el("img", { class: "avatar chats-row__avatar", src: avatarUrl, alt: "", width: "40", height: "40" });
      } else {
        avatarNode = el("span", { class: "chats-row__initials", "aria-hidden": "true" }, cardInitials(charName));
        avatarNode.style.setProperty("--hue", String(avatarHue(charName)));
      }

      const time = relativeTime(chat.updated_at);
      const titleSpan = el("strong", { class: "chats-row__title" }, chat.title || "New chat");

      const mainLink = el(
        "a",
        { class: "chats-row__link", href: `#/chat/${encodeURIComponent(chat.id)}` },
        avatarNode,
        el(
          "div",
          { class: "chats-row__meta" },
          titleSpan,
          el("span", { class: "status-line" }, `${charName} · `, el("time", { title: time.full }, time.rel)),
        ),
      );

      const renameBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm" }, "Rename");
      const deleteBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm" }, "Delete");
      const rowEl = el(
        "article",
        { class: "card chats-row" },
        mainLink,
        el("div", { class: "row chats-row__actions" }, renameBtn, deleteBtn),
      );

      on(renameBtn, "click", () => {
        const input = el("input", { id: "chats-rename-input", class: "input", type: "text", maxlength: "120" });
        input.value = chat.title || "";
        const errEl = el("p", { class: "field-error" });
        errEl.hidden = true;
        const form = el(
          "form",
          { class: "stack" },
          el("div", { class: "field" }, el("label", { class: "label", for: "chats-rename-input" }, "Chat title"), input, errEl),
          el("div", { class: "modal__actions" }, el("button", { type: "submit", class: "btn btn--primary" }, "Save")),
        );
        const modal = openModal({ title: "Rename chat", content: form });
        on(form, "submit", async (e) => {
          e.preventDefault();
          try {
            const updated = await db.chats.rename(chat.id, input.value);
            item.chat = updated;
            titleSpan.textContent = updated.title;
            modal.close();
          } catch (err) {
            errEl.textContent = err?.message || "Invalid title.";
            errEl.hidden = false;
          }
        });
      });

      on(deleteBtn, "click", async () => {
        const ok = await confirmModal({
          title: "Delete chat?",
          message: "Delete this chat? Its messages and notes are removed.",
          confirmLabel: "Delete",
        });
        if (!ok) return;
        await db.chats.remove(chat.id);
        rowsData = rowsData.filter((r) => r.chat.id !== chat.id);
        rowEl.remove();
        if (rowsData.length === 0) {
          renderRows();
        } else {
          countLine.textContent = `${listWrap.children.length} ${listWrap.children.length === 1 ? "chat" : "chats"}`;
        }
      });

      listWrap.appendChild(rowEl);
    }
  }

  on(searchInput, "input", () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(renderRows, 200);
  });

  async function load() {
    clear(listWrap);
    mount(listWrap, el("div", { class: "skeleton chats-skel" }), el("div", { class: "skeleton chats-skel" }));
    countLine.textContent = "Loading chats...";

    try {
      db = await getAdapter("db");
      storage = await getAdapter("storage");
      const [chatList, chars] = await Promise.all([db.chats.list(), db.characters.list({ scope: "all" })]);
      if (ctx.signal?.aborted) return;

      const charMap = new Map(chars.map((c) => [c.id, c]));
      rowsData = [...chatList]
        .sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""))
        .map((chat) => {
          const card = charMap.get(chat.character_id);
          return {
            chat,
            charName: card ? card.name : "Deleted character",
            avatarPath: card ? card.avatar_path : "",
          };
        });
      renderRows();
    } catch (err) {
      if (ctx.signal?.aborted) return;
      console.error("Chats load failed:", err);
      clear(listWrap);
      countLine.textContent = "Could not load chats";
      mount(
        listWrap,
        el(
          "div",
          { class: "error-state" },
          el("h2", { class: "error-state__title" }, "Could not load chats"),
          el("p", { class: "status-line" }, err?.message || "Unexpected error."),
          el("button", { type: "button", class: "btn btn--secondary", onClick: load }, "Retry"),
        ),
      );
    }
  }

  load();
  return page;
}
