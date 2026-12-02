// Role: Character detail page displaying card info, greeting preview, and chat launch actions.
// Inputs: Router context ({ params: { id }, navigate, setTitle }).
// Output: Character detail DOM node; exports styles[].
// Threats: Exposing private persona to non-owners, double-submit on Start chat, missing card errors.
// Stack: ../dom.js, ../adapters/index.js, ../core/cardSchema.js, ../components/characterCard.js

import { el } from "../dom.js";
import { getAdapter } from "../adapters/index.js";
import { avatarHue, cardInitials, previewText } from "../core/cardSchema.js";
import { styles as cardStyles } from "../components/characterCard.js";

export const styles = [...cardStyles, "css/pages/character.css"];

export default async function render(ctx) {
  const db = await getAdapter("db");
  const storage = await getAdapter("storage");

  let card;
  try {
    card = await db.characters.get(ctx.params.id);
  } catch (err) {
    if (err?.code === "not_found") {
      ctx.setTitle("Character not found");
      return el(
        "section",
        { class: "empty-state" },
        el("h1", null, "Character not found"),
        el("p", { class: "status-line" }, "This character may be private or no longer exists."),
        el("a", { class: "btn btn--primary", href: "#/explore" }, "Back to Explore"),
      );
    }
    throw err;
  }

  ctx.setTitle(card.name);

  const [user, allChats] = await Promise.all([db.auth.getUser(), db.chats.list()]);
  const isOwner = card.owner_id === user.id;
  const existingChats = allChats.filter((c) => c.character_id === card.id);
  const avatarUrl = card.avatar_path ? storage.getUrl(card.avatar_path) : "";

  let avatarNode;
  if (avatarUrl) {
    avatarNode = el("img", {
      class: "char-detail__avatar",
      src: avatarUrl,
      alt: `${card.name} avatar`,
      width: "96",
      height: "96",
    });
  } else {
    avatarNode = el(
      "span",
      { class: "char-detail__initials", "aria-hidden": "true" },
      cardInitials(card.name),
    );
    avatarNode.style.setProperty("--hue", String(avatarHue(card.name)));
  }

  const actionError = el("p", { class: "field-error", role: "alert" });
  actionError.hidden = true;

  let creating = false;
  async function handleStartChat(btn, defaultLabel) {
    if (creating) return;
    creating = true;
    btn.disabled = true;
    btn.textContent = "Starting...";
    actionError.hidden = true;
    try {
      const chat = await db.chats.create(card.id);
      ctx.navigate(`#/chat/${encodeURIComponent(chat.id)}`);
    } catch (err) {
      creating = false;
      btn.disabled = false;
      btn.textContent = defaultLabel;
      actionError.textContent = err?.message || "Could not start chat.";
      actionError.hidden = false;
    }
  }

  const actions = [];
  if (existingChats.length > 0) {
    actions.push(
      el(
        "a",
        { class: "btn btn--primary", href: `#/chat/${encodeURIComponent(existingChats[0].id)}` },
        "Continue last chat",
      ),
    );
    const newChatBtn = el("button", { type: "button", class: "btn btn--secondary" }, "New chat");
    newChatBtn.addEventListener("click", () => handleStartChat(newChatBtn, "New chat"));
    actions.push(newChatBtn);
  } else {
    const startBtn = el("button", { type: "button", class: "btn btn--primary" }, "Start chat");
    startBtn.addEventListener("click", () => handleStartChat(startBtn, "Start chat"));
    actions.push(startBtn);
  }

  if (isOwner) {
    actions.push(
      el("a", { class: "btn btn--ghost", href: `#/editor/${encodeURIComponent(card.id)}` }, "Edit"),
    );
  }

  const tags = Array.isArray(card.tags) ? card.tags : [];
  const detailBlocks = [];

  if (card.scenario) {
    detailBlocks.push(
      el(
        "section",
        { class: "card stack" },
        el("h2", null, "Scenario"),
        el("p", null, previewText(card.scenario, card.name)),
      ),
    );
  }

  if (card.greeting) {
    detailBlocks.push(
      el(
        "section",
        { class: "card stack" },
        el("h2", null, "Greeting preview"),
        el("p", { class: "char-detail__greeting" }, previewText(card.greeting, card.name)),
      ),
    );
  }

  if (isOwner && card.persona) {
    detailBlocks.push(
      el(
        "section",
        { class: "card stack" },
        el("h2", null, "Persona (owner only)"),
        el("p", null, card.persona),
      ),
    );
  }

  if (isOwner && card.example_dialogue) {
    detailBlocks.push(
      el(
        "section",
        { class: "card stack" },
        el("h2", null, "Example dialogue (owner only)"),
        el("pre", { class: "char-detail__dialogue" }, card.example_dialogue),
      ),
    );
  }

  return el(
    "article",
    { class: "stack char-detail" },
    el("a", { class: "btn btn--ghost btn--sm char-detail__back", href: "#/explore" }, "Back to Explore"),
    el(
      "header",
      { class: "card char-detail__hero" },
      avatarNode,
      el(
        "div",
        { class: "stack" },
        el(
          "div",
          { class: "row" },
          el("h1", null, card.name),
          el("span", { class: "chip" }, card.visibility || "private"),
        ),
        card.tagline ? el("p", { class: "status-line" }, card.tagline) : null,
        tags.length > 0 ? el("div", { class: "row" }, ...tags.map((t) => el("span", { class: "chip" }, t))) : null,
        el("div", { class: "row" }, ...actions),
        actionError,
      ),
    ),
    ...detailBlocks,
  );
}
