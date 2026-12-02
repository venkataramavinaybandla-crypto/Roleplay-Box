// Role: Accessible modal dialog and promise-based confirmation dialog components.
// Inputs: Title, content Node or string, onClose callback, and confirmModal options.
// Output: { close } handle from openModal() and Promise<boolean> from confirmModal().
// Threats: Focus escaping dialog, body scroll remaining locked, stacked modals, lost opener focus.
// Stack: ../dom.js

import { el, mount, on } from "../dom.js";

const FOCUSABLE_SEL =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

let activeModal = null;

export function openModal({ title = "Dialog", content, onClose } = {}) {
  if (activeModal) {
    activeModal.close();
  }

  const opener = document.activeElement;
  const prevOverflow = document.body.style.overflow;
  document.body.style.overflow = "hidden";

  const titleId = `modal-title-${Date.now().toString(36)}`;
  const closeBtn = el(
    "button",
    { type: "button", class: "btn btn--ghost btn--sm", "aria-label": "Close dialog" },
    "Close",
  );
  const body = el("div", { class: "modal__body" });
  if (content !== undefined && content !== null) {
    mount(body, content);
  }

  const dialog = el(
    "div",
    {
      class: "modal",
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": titleId,
      tabindex: "-1",
    },
    el("div", { class: "modal__head" }, el("h2", { id: titleId }, title), closeBtn),
    body,
  );

  const backdrop = el("div", { class: "modal-backdrop" }, dialog);
  document.body.appendChild(backdrop);

  let closed = false;
  const unsubs = [];

  function close() {
    if (closed) return;
    closed = true;
    for (const unsub of unsubs) unsub();
    backdrop.remove();
    document.body.style.overflow = prevOverflow;
    if (activeModal?.close === close) activeModal = null;
    if (opener && typeof opener.focus === "function") {
      opener.focus();
    }
    onClose?.();
  }

  unsubs.push(
    on(closeBtn, "click", close),
    on(backdrop, "click", (e) => {
      if (e.target === backdrop) close();
    }),
    on(document, "keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
        return;
      }
      if (e.key === "Tab") {
        const focusables = [...dialog.querySelectorAll(FOCUSABLE_SEL)];
        if (focusables.length === 0) {
          e.preventDefault();
          dialog.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }),
  );

  const firstFocusable = dialog.querySelector(FOCUSABLE_SEL) || dialog;
  firstFocusable.focus();

  activeModal = { close };
  return { close };
}

export function confirmModal({ title = "Confirm", message = "Are you sure?", confirmLabel = "Confirm" } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const cancelBtn = el("button", { type: "button", class: "btn btn--ghost" }, "Cancel");
    const okBtn = el("button", { type: "button", class: "btn btn--primary" }, confirmLabel);
    const content = el(
      "div",
      { class: "stack" },
      el("p", { class: "status-line" }, message),
      el("div", { class: "modal__actions" }, cancelBtn, okBtn),
    );

    const modal = openModal({
      title,
      content,
      onClose: () => settle(false),
    });

    on(cancelBtn, "click", () => {
      settle(false);
      modal.close();
    });
    on(okBtn, "click", () => {
      settle(true);
      modal.close();
    });
  });
}
