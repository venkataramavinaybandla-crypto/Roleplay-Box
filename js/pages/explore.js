// Role: Explore page listing public and owned characters with search and tag filtering.
// Inputs: Router context ({ query, config, signal }).
// Output: Explore section DOM node; exports title and styles[].
// Threats: Stale async updates after navigation, URL state drift, excessive DB queries on keystroke.
// Stack: ../dom.js, ../adapters/index.js, ../data/seedCards.js, ../components/characterCard.js

import { clear, el, mount, on } from "../dom.js";
import { getAdapter } from "../adapters/index.js";
import { ensureSeeds } from "../data/seedCards.js";
import { createCharacterCard, styles as cardStyles } from "../components/characterCard.js";

export const title = "Explore";
export const styles = [...cardStyles, "css/pages/explore.css"];

function createSkeletonGrid() {
  return el(
    "div",
    { class: "grid-cards", "aria-hidden": "true" },
    ...Array.from({ length: 6 }, () =>
      el(
        "div",
        { class: "card explore-skeleton" },
        el("div", { class: "skeleton explore-skeleton__avatar" }),
        el(
          "div",
          { class: "stack" },
          el("div", { class: "skeleton explore-skeleton__title" }),
          el("div", { class: "skeleton explore-skeleton__line" }),
        ),
      ),
    ),
  );
}

function topTags(cards, limit = 12) {
  const counts = new Map();
  for (const card of cards) {
    if (!Array.isArray(card.tags)) continue;
    for (const tag of card.tags) {
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([tag]) => tag);
}

export default async function render(ctx) {
  let queryText = (ctx.query?.get("q") || "").trim();
  const selectedTags = new Set(ctx.query?.getAll("tag") || []);

  const searchInput = el("input", {
    id: "explore-search",
    class: "input",
    type: "search",
    value: queryText,
    placeholder: "Search by name or tagline",
  });

  const tagBar = el("div", { class: "explore-tags", role: "group", "aria-label": "Filter by tag" });
  const countLine = el("p", { class: "status-line", "aria-live": "polite" }, "Loading characters...");
  const resultsWrap = el("div", { class: "explore-results" }, createSkeletonGrid());

  const page = el(
    "section",
    { class: "stack" },
    el(
      "header",
      { class: "page-head" },
      el("h1", null, "Explore"),
      el("p", { class: "status-line" }, "Discover characters ready for conversation."),
    ),
    el(
      "div",
      { class: "explore-controls" },
      el("div", { class: "field" }, el("label", { class: "label", for: "explore-search" }, "Search characters"), searchInput),
      tagBar,
      countLine,
    ),
    resultsWrap,
  );

  let allCards = [];
  let storage = null;
  let debounceTimer = null;

  function syncUrl() {
    const params = new URLSearchParams();
    if (queryText) params.set("q", queryText);
    for (const tag of selectedTags) params.append("tag", tag);
    const qs = params.toString();
    const nextHash = qs ? `#/explore?${qs}` : "#/explore";
    if (typeof history !== "undefined" && typeof history.replaceState === "function") {
      history.replaceState(null, "", nextHash);
    }
  }

  function renderResults() {
    clear(resultsWrap);

    if (allCards.length === 0) {
      countLine.textContent = "0 characters";
      mount(
        resultsWrap,
        el(
          "div",
          { class: "empty-state" },
          el("h2", null, "No characters yet"),
          el("p", { class: "status-line" }, "Create your first character to start a story."),
          el("a", { class: "btn btn--primary", href: "#/editor" }, "Create character"),
        ),
      );
      return;
    }

    const q = queryText.toLowerCase();
    const filtered = allCards.filter((card) => {
      const matchesQuery =
        !q ||
        (card.name || "").toLowerCase().includes(q) ||
        (card.tagline || "").toLowerCase().includes(q);
      const matchesTags =
        selectedTags.size === 0 ||
        (Array.isArray(card.tags) && card.tags.some((t) => selectedTags.has(t)));
      return matchesQuery && matchesTags;
    });

    countLine.textContent = `${filtered.length} ${filtered.length === 1 ? "character" : "characters"}`;

    if (filtered.length === 0) {
      const clearBtn = el(
        "button",
        {
          type: "button",
          class: "btn btn--secondary",
          onClick: () => {
            queryText = "";
            searchInput.value = "";
            selectedTags.clear();
            renderTagChips();
            syncUrl();
            renderResults();
          },
        },
        "Clear filters",
      );
      mount(
        resultsWrap,
        el(
          "div",
          { class: "empty-state" },
          el("h2", null, "No matching characters"),
          el("p", { class: "status-line" }, "Try a different search term or clear active tags."),
          clearBtn,
        ),
      );
      return;
    }

    const grid = el(
      "div",
      { class: "grid-cards" },
      ...filtered.map((card) => {
        const avatarUrl = card.avatar_path && storage ? storage.getUrl(card.avatar_path) : "";
        return createCharacterCard(card, { avatarUrl, showVisibility: false });
      }),
    );
    mount(resultsWrap, grid);
  }

  function renderTagChips() {
    clear(tagBar);
    const tags = topTags(allCards, 12);
    for (const tag of tags) {
      const pressed = selectedTags.has(tag);
      const btn = el(
        "button",
        {
          type: "button",
          class: "chip explore-chip",
          "aria-pressed": String(pressed),
          onClick: () => {
            if (selectedTags.has(tag)) {
              selectedTags.delete(tag);
            } else {
              selectedTags.add(tag);
            }
            btn.setAttribute("aria-pressed", String(selectedTags.has(tag)));
            syncUrl();
            renderResults();
          },
        },
        tag,
      );
      tagBar.appendChild(btn);
    }
  }

  on(searchInput, "input", () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      queryText = searchInput.value.trim();
      syncUrl();
      renderResults();
    }, 250);
  });

  async function load() {
    clear(resultsWrap);
    mount(resultsWrap, createSkeletonGrid());
    countLine.textContent = "Loading characters...";

    try {
      const db = await getAdapter("db");
      storage = await getAdapter("storage");
      await ensureSeeds(db, ctx.config);
      const list = await db.characters.list({ scope: "all" });
      if (ctx.signal?.aborted) return;

      allCards = [...list].sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
      renderTagChips();
      renderResults();
    } catch (err) {
      if (ctx.signal?.aborted) return;
      console.error("Explore load failed:", err);
      clear(resultsWrap);
      countLine.textContent = "Could not load characters";
      mount(
        resultsWrap,
        el(
          "div",
          { class: "error-state" },
          el("h2", { class: "error-state__title" }, "Could not load characters"),
          el("p", { class: "status-line" }, err?.message || "Unexpected error."),
          el("button", { type: "button", class: "btn btn--secondary", onClick: load }, "Retry"),
        ),
      );
    }
  }

  load();
  return page;
}
