// Role: Reusable character card component with safe avatar fallback and tag summary.
// Inputs: Character card object and options ({ avatarUrl, showVisibility }).
// Output: Article DOM node wrapping one link to #/character/<id>; exports styles[].
// Threats: Raw HTML injection, missing alt text, layout breakage from long names or many tags.
// Stack: ../dom.js, ../core/cardSchema.js

import { el } from "../dom.js";
import { avatarHue, cardInitials } from "../core/cardSchema.js";

export const styles = ["css/components/characterCard.css"];

export function createCharacterCard(card, { avatarUrl = "", showVisibility = false } = {}) {
  const href = `#/character/${encodeURIComponent(card.id)}`;

  let avatarNode;
  if (avatarUrl) {
    avatarNode = el("img", {
      class: "char-card__avatar",
      src: avatarUrl,
      alt: "",
      width: "56",
      height: "56",
      loading: "lazy",
    });
  } else {
    avatarNode = el(
      "span",
      { class: "char-card__initials", "aria-hidden": "true" },
      cardInitials(card.name),
    );
    avatarNode.style.setProperty("--hue", String(avatarHue(card.name)));
  }

  const tags = Array.isArray(card.tags) ? card.tags : [];
  const visibleTags = tags.slice(0, 3).map((tag) => el("span", { class: "chip" }, tag));
  if (tags.length > 3) {
    visibleTags.push(el("span", { class: "chip" }, `+${tags.length - 3}`));
  }

  const headerRow = el(
    "div",
    { class: "char-card__head" },
    el("h2", { class: "char-card__name" }, card.name),
    showVisibility
      ? el("span", { class: "chip char-card__vis" }, card.visibility || "private")
      : null,
  );

  const meta = el(
    "div",
    { class: "char-card__body" },
    headerRow,
    card.tagline ? el("p", { class: "char-card__tagline" }, card.tagline) : null,
    visibleTags.length > 0 ? el("div", { class: "char-card__tags" }, ...visibleTags) : null,
  );

  return el(
    "article",
    { class: "char-card" },
    el("a", { class: "char-card__link", href }, avatarNode, meta),
  );
}
