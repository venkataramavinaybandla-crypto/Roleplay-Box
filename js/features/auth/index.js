// Role: Auth feature module registering header account controls and reload-on-switch lifecycle.
// Inputs: Feature context ({ slots, config, adapters }) and optional test deps ({ reload, doc }).
// Output: Unsubscribe function cleaning up auth and document event listeners.
// Threats: Stale private data after account switch, leaked auth/DOM listeners, blocking startup.
// Stack: ../../dom.js, ../../core/cardSchema.js, ../../components/authModal.js

import { clear, el, mount, on } from "../../dom.js";
import { avatarHue } from "../../core/cardSchema.js";
import {
  displayNameOf,
  initialsOf,
  openAuthModal,
  styles as modalStyles,
} from "../../components/authModal.js";

function normalizeUserId(user) {
  if (!user || user.guest || !user.id || user.id === "local-user") return null;
  return user.id;
}

function ensureStyles(doc) {
  if (!doc?.head || typeof doc.createElement !== "function") return;
  for (const href of modalStyles) {
    if (doc.querySelector(`link[rel="stylesheet"][href="${href}"]`)) continue;
    const link = doc.createElement("link");
    link.setAttribute("rel", "stylesheet");
    link.setAttribute("href", href);
    doc.head.appendChild(link);
  }
}

export function register({ slots, adapters } = {}, deps = {}) {
  const reload = deps.reload ?? (() => globalThis.location?.reload?.());
  const doc = deps.doc !== undefined ? deps.doc : globalThis.document;

  ensureStyles(doc);

  let dbRef = null;
  let currentUser = null;
  let lastUserId = null;
  let initialized = false;
  let activeModal = null;
  let unsubAuth = null;
  let unsubDocEvent = null;
  let containerRef = null;

  function openSignIn() {
    if (!dbRef || normalizeUserId(currentUser) !== null) return;
    activeModal = openAuthModal({ db: dbRef, mode: "signin" });
  }

  function renderSlot(user) {
    if (!containerRef) return;
    clear(containerRef);

    if (normalizeUserId(user) === null) {
      const signInBtn = el("button", { type: "button", class: "btn btn--secondary btn--sm" }, "Sign in");
      on(signInBtn, "click", openSignIn);
      mount(containerRef, signInBtn);
      return;
    }

    const name = displayNameOf(user);
    const initials = initialsOf(user);
    const wrap = el("div", { class: "auth-menu-wrap" });

    const trigger = el(
      "button",
      {
        type: "button",
        class: "auth-avatar-btn",
        "aria-haspopup": "menu",
        "aria-expanded": "false",
        "aria-label": `Account menu for ${name}`,
      },
      initials,
    );
    trigger.style.setProperty("--hue", String(avatarHue(name)));

    const signOutBtn = el("button", { type: "button", class: "btn btn--ghost btn--sm auth-menu__item", role: "menuitem" }, "Sign out");
    const menu = el(
      "div",
      { class: "card auth-menu", role: "menu" },
      el("div", { class: "auth-menu__who" }, el("strong", null, name), el("span", { class: "status-line" }, user.email || "")),
      signOutBtn,
    );
    menu.hidden = true;

    function setOpen(open) {
      menu.hidden = !open;
      trigger.setAttribute("aria-expanded", String(open));
      if (open) signOutBtn.focus();
    }

    on(trigger, "click", () => setOpen(menu.hidden));
    on(signOutBtn, "click", async () => {
      setOpen(false);
      await dbRef?.auth.signOut();
    });
    on(menu, "keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        trigger.focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        signOutBtn.focus();
      }
    });

    if (doc?.addEventListener) {
      on(doc, "click", (e) => {
        if (!menu.hidden && !wrap.contains(e.target)) {
          setOpen(false);
        }
      });
    }

    mount(wrap, trigger, menu);
    mount(containerRef, wrap);
  }

  async function init() {
    try {
      dbRef = await adapters.getAdapter("db");
      currentUser = await dbRef.auth.getUser();
      lastUserId = normalizeUserId(currentUser);
      initialized = true;
      renderSlot(currentUser);

      unsubAuth = await dbRef.auth.onAuthChange((nextUser) => {
        currentUser = nextUser;
        const nextId = normalizeUserId(nextUser);
        if (!initialized) return;
        if (nextId !== lastUserId) {
          lastUserId = nextId;
          activeModal?.close?.();
          activeModal = null;
          reload();
        }
      });
    } catch (err) {
      console.error("Auth feature initialization failed:", err);
      renderSlot(null);
    }
  }

  slots.provide("header.actions", {
    id: "auth",
    order: 100,
    render(container) {
      containerRef = el("div", { class: "auth-slot" });
      if (container && typeof container.appendChild === "function") {
        container.appendChild(containerRef);
      }
      init();
      return containerRef;
    },
  });

  if (doc?.addEventListener) {
    const handler = () => openSignIn();
    doc.addEventListener("rpb:auth-required", handler);
    unsubDocEvent = () => doc.removeEventListener("rpb:auth-required", handler);
  }

  return () => {
    unsubAuth?.();
    unsubDocEvent?.();
    activeModal?.close?.();
  };
}
