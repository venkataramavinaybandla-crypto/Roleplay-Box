// Role: User's personal character library with visibility toggle and delete actions.
// Inputs: Router context ({ signal }).
// Output: Library section DOM node; exports title and styles[].
// Threats: Stale DOM after delete/toggle, double-click mutations, full re-render flicker.
// Stack: ../dom.js, ../adapters/index.js, ../components/characterCard.js, ../components/modal.js

import { clear, el, mount, on } from "../dom.js";
import { getAdapter } from "../adapters/index.js";
import { createCharacterCard, styles as cardStyles } from "../components/characterCard.js";
import { confirmModal } from "../components/modal.js";

export const title = "My characters";
export const styles = [...cardStyles, "css/pages/library.css"];

function createSkeletonList() {
  return el(
    "div",
    { class: "grid-cards", "aria-hidden": "true" },
    ...Array.from({ length: 3 }, () =>
      el(
        "div",
        { class: "card stack" },
        el("div", { class: "skeleton library-skel-line" }),
        el("div", { class: "skeleton library-skel-sub" }),
      ),
    ),
  );
}

export default async function render(ctx) {
  const countLine = el("p", { class: "status-line", "aria-live": "polite" }, "Loading characters...");
  const listWrap = el("div", { class: "stack" }, createSkeletonList());

  const page = el(
    "section",
    { class: "stack" },
    el(
      "header",
      { class: "page-head library-head" },
      el(
        "div",
        { class: "stack" },
        el("h1", null, "My characters"),
        countLine,
      ),
      el("a", { class: "btn btn--primary", href: "#/editor" }, "New character"),
    ),
    listWrap,
  );

  function renderEmpty() {
    clear(listWrap);
    countLine.textContent = "0 characters";
    mount(
      listWrap,
      el(
        "div",
        { class: "empty-state" },
        el("h2", null, "No characters yet"),
        el("p", { class: "status-line" }, "Create your own character cards to chat with or share publicly."),
        el("a", { class: "btn btn--primary", href: "#/editor" }, "Create your first character"),
      ),
    );
  }

  function renderItem(card, db, storage, grid) {
    let currentCard = card;
    const itemWrap = el("div", { class: "library-item" });
    const cardSlot = el("div", { class: "library-item__card" });
    const inlineErr = el("p", { class: "field-error" });
    inlineErr.hidden = true;

    const editLink = el(
      "a",
      { class: "btn btn--ghost btn--sm", href: `#/editor/${encodeURIComponent(card.id)}` },
      "Edit",
    );
    const visBtn = el("button", { type: "button", class: "btn btn--secondary btn--sm" });
    const delBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm" }, "Delete");

    function updateCardView() {
      clear(cardSlot);
      const avatarUrl = currentCard.avatar_path ? storage.getUrl(currentCard.avatar_path) : "";
      mount(cardSlot, createCharacterCard(currentCard, { avatarUrl, showVisibility: true }));
      visBtn.textContent = currentCard.visibility === "public" ? "Make private" : "Make public";
    }

    updateCardView();

    on(visBtn, "click", async () => {
      if (visBtn.disabled) return;
      inlineErr.hidden = true;
      visBtn.disabled = true;
      const nextVis = currentCard.visibility === "public" ? "private" : "public";
      try {
        currentCard = await db.characters.update(currentCard.id, { visibility: nextVis });
        updateCardView();
      } catch (err) {
        inlineErr.textContent = err?.message || "Could not update visibility.";
        inlineErr.hidden = false;
      } finally {
        visBtn.disabled = false;
      }
    });

    on(delBtn, "click", async () => {
      const ok = await confirmModal({
        title: "Delete character?",
        message: `Delete ${currentCard.name}? Existing chats keep their history.`,
        confirmLabel: "Delete",
      });
      if (!ok) return;
      inlineErr.hidden = true;
      delBtn.disabled = true;
      try {
        await db.characters.remove(currentCard.id);
        itemWrap.remove();
        const remaining = grid.children.length;
        if (remaining === 0) {
          renderEmpty();
        } else {
          countLine.textContent = `${remaining} ${remaining === 1 ? "character" : "characters"}`;
        }
      } catch (err) {
        delBtn.disabled = false;
        inlineErr.textContent = err?.message || "Could not delete character.";
        inlineErr.hidden = false;
      }
    });

    mount(
      itemWrap,
      cardSlot,
      el("div", { class: "row library-item__actions" }, editLink, visBtn, delBtn),
      inlineErr,
    );
    return itemWrap;
  }

  async function load() {
    clear(listWrap);
    mount(listWrap, createSkeletonList());
    countLine.textContent = "Loading characters...";

    try {
      const db = await getAdapter("db");
      const storage = await getAdapter("storage");
      const list = await db.characters.list({ scope: "mine" });
      if (ctx.signal?.aborted) return;

      const sorted = [...list].sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""));
      if (sorted.length === 0) {
        renderEmpty();
        return;
      }

      countLine.textContent = `${sorted.length} ${sorted.length === 1 ? "character" : "characters"}`;
      const grid = el("div", { class: "grid-cards" });
      for (const card of sorted) {
        grid.appendChild(renderItem(card, db, storage, grid));
      }
      clear(listWrap);
      mount(listWrap, grid);
    } catch (err) {
      if (ctx.signal?.aborted) return;
      console.error("Library load failed:", err);
      clear(listWrap);
      countLine.textContent = "Could not load characters";
      mount(
        listWrap,
        el(
          "div",
          { class: "error-state" },
          el("h2", { class: "error-state__title" }, "Could not load your characters"),
          el("p", { class: "status-line" }, err?.message || "Unexpected error."),
          el("button", { type: "button", class: "btn btn--secondary", onClick: load }, "Retry"),
        ),
      );
    }
  }

  load();
  return page;
}
