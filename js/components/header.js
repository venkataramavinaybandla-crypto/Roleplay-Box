// Role: Accessible site header with wordmark, navigation, mobile menu, and extension slots.
// Inputs: Navigate helper, config object, and active route page name.
// Output: Header DOM node and setActive(path) updater for aria-current state.
// Threats: Trapped mobile menu on Escape, missing aria-current, broken slot containers.
// Stack: ../dom.js, ../slots.js

import { el, on } from "../dom.js";
import { fill } from "../slots.js";

const NAV_ITEMS = [
  { page: "home", label: "Home", href: "#/" },
  { page: "explore", label: "Explore", href: "#/explore" },
  { page: "library", label: "My characters", href: "#/library" },
  { page: "chats", label: "Chats", href: "#/chats" },
];

export function createHeader({ navigate, config } = {}) {
  const navId = "primary-nav";
  const links = NAV_ITEMS.map((item) =>
    el("a", { class: "nav-link", href: item.href, "data-page": item.page }, item.label),
  );

  const nav = el("nav", { id: navId, class: "nav", "aria-label": "Primary" }, ...links);
  const toggleBtn = el(
    "button",
    {
      type: "button",
      class: "btn btn--ghost btn--sm nav-toggle",
      "aria-expanded": "false",
      "aria-controls": navId,
    },
    "Menu",
  );

  const actionsSlot = el("div", { class: "slot-box" });
  const statusSlot = el("div", { class: "slot-box" });
  const slotsWrap = el("div", { class: "header-slots" }, statusSlot, actionsSlot);

  function setMenuOpen(open) {
    nav.classList.toggle("is-open", open);
    toggleBtn.setAttribute("aria-expanded", String(open));
  }

  on(toggleBtn, "click", () => {
    const isOpen = toggleBtn.getAttribute("aria-expanded") === "true";
    setMenuOpen(!isOpen);
  });

  on(nav, "click", (e) => {
    if (e.target.closest("a")) setMenuOpen(false);
  });

  on(document, "keydown", (e) => {
    if (e.key === "Escape" && toggleBtn.getAttribute("aria-expanded") === "true") {
      setMenuOpen(false);
      toggleBtn.focus();
    }
  });

  const mark = el("img", {
    src: "favicon.png",
    alt: "",
    width: "28",
    height: "28",
    class: "brand__mark",
  });
  on(mark, "error", () => mark.remove());

  const brand = el("a", { class: "brand", href: "#/" }, mark, "Roleplay Box");

  const node = el(
    "header",
    { class: "site-header" },
    el("div", { class: "site-header__inner" }, brand, toggleBtn, nav, slotsWrap),
  );

  fill("header.status", statusSlot, { navigate, config });
  fill("header.actions", actionsSlot, { navigate, config });

  function setActive(page) {
    for (const link of links) {
      if (link.getAttribute("data-page") === page) {
        link.setAttribute("aria-current", "page");
      } else {
        link.removeAttribute("aria-current");
      }
    }
  }

  return { node, setActive };
}
