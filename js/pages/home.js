// Role: Home page view with hero introduction, primary CTAs, and core value tiles.
// Inputs: Router context object.
// Output: Section DOM node for the home route; exports title metadata.
// Threats: Scope creep mentioning unbuilt v2/v3 media features, broken CTA links.
// Stack: ../dom.js

import { el } from "../dom.js";

export const title = "Home";

const VALUE_TILES = [
  {
    title: "Characters with depth",
    desc: "Shape persona, scenario, greeting, and example dialogue in structured character cards.",
  },
  {
    title: "Memory that holds",
    desc: "Pinned reminders and rolling summaries keep long conversations consistent.",
  },
  {
    title: "Yours alone",
    desc: "Characters and chats stay private by default, with full control over what you share.",
  },
];

export default async function render() {
  const hero = el(
    "section",
    { class: "hero" },
    el("h1", { class: "hero__title" }, "Step into any story."),
    el(
      "p",
      { class: "hero__subtitle" },
      "Create custom characters and talk to them with memory that keeps the story straight.",
    ),
    el(
      "div",
      { class: "hero__actions" },
      el("a", { class: "btn btn--primary btn--lg", href: "#/explore" }, "Explore characters"),
      el("a", { class: "btn btn--secondary btn--lg", href: "#/editor" }, "Create a character"),
    ),
  );

  const tiles = el(
    "section",
    { class: "value-grid", "aria-label": "Core features" },
    ...VALUE_TILES.map((tile) =>
      el(
        "article",
        { class: "card value-tile" },
        el("h2", { class: "value-tile__title" }, tile.title),
        el("p", { class: "value-tile__desc" }, tile.desc),
      ),
    ),
  );

  return el("div", null, hero, tiles);
}
