// Role: Header health status pill feature polling gateway availability and model alignment.
// Inputs: Feature context ({ slots, config, adapters }) and optional test deps ({ doc, setIntervalFn, clearIntervalFn }).
// Output: Unsubscribe function cleaning up polling timers and visibility listeners.
// Threats: Polling while tab is hidden, noisy screen-reader announcements, uncaught health errors.
// Stack: ../../dom.js

import { el, mount, on } from "../../dom.js";

const POLL_INTERVAL_MS = 30 * 1000;
const STYLESHEET_HREF = "css/components/statusPill.css";

function ensureStyles(doc) {
  if (!doc?.head || typeof doc.createElement !== "function") return;
  if (doc.querySelector?.(`link[rel="stylesheet"][href="${STYLESHEET_HREF}"]`)) return;
  const link = doc.createElement("link");
  link.setAttribute("rel", "stylesheet");
  link.setAttribute("href", STYLESHEET_HREF);
  doc.head.appendChild(link);
}

function formatStatus(result, expectedModel) {
  if (!result || !result.ok || !result.reachable) {
    return {
      modifier: "offline",
      label: "Offline",
      title: "Story engine offline. Click to re-check.",
      ariaLabel: "Story engine offline. Click to re-check.",
    };
  }

  const models = Array.isArray(result.models) ? result.models : [];
  const mismatch = Boolean(expectedModel && !models.includes(expectedModel));
  const noStreaming = result.streaming === false;

  if (mismatch) {
    const served = models.length > 0 ? models.join(", ") : "none";
    const label = noStreaming ? "Model mismatch · No streaming" : "Model mismatch";
    const detail = `Model mismatch: served model is ${served}, expected ${expectedModel}. Click to re-check.`;
    return {
      modifier: "mismatch",
      label,
      title: detail,
      ariaLabel: detail,
    };
  }

  const label = noStreaming ? "Online · No streaming" : "Online";
  return {
    modifier: "online",
    label,
    title: `${label}. Click to re-check.`,
    ariaLabel: `${label}. Click to re-check.`,
  };
}

export function register({ slots, config, adapters } = {}, deps = {}) {
  const doc = deps.doc !== undefined ? deps.doc : globalThis.document;
  const setIntervalFn = deps.setIntervalFn ?? globalThis.setInterval;
  const clearIntervalFn = deps.clearIntervalFn ?? globalThis.clearInterval;

  ensureStyles(doc);

  const isMock = config?.LLM_PROVIDER === "mock";
  let timerId = null;
  let unsubVisibility = null;
  let llmRef = null;
  let pillBtn = null;
  let labelEl = null;
  let lastStateKey = "";
  let disposed = false;

  function applyState({ modifier, label, title, ariaLabel }) {
    if (!pillBtn || !labelEl) return;
    pillBtn.className = `status-pill status-pill--${modifier}`;
    pillBtn.setAttribute("title", title);
    pillBtn.setAttribute("aria-label", ariaLabel);
    const stateKey = `${modifier}:${label}`;
    if (stateKey !== lastStateKey) {
      lastStateKey = stateKey;
      labelEl.textContent = label;
    }
  }

  async function checkNow() {
    if (disposed || isMock) return;
    try {
      if (!llmRef) {
        llmRef = await adapters?.getAdapter?.("llm", { config });
      }
      const res = await llmRef?.health?.();
      if (disposed) return;
      applyState(formatStatus(res, config?.LLM_MODEL));
    } catch {
      if (disposed) return;
      applyState(formatStatus({ ok: false, reachable: false }, config?.LLM_MODEL));
    }
  }

  function startPolling() {
    if (disposed || isMock || timerId !== null) return;
    if (doc?.visibilityState === "hidden") return;
    timerId = setIntervalFn(() => {
      checkNow();
    }, POLL_INTERVAL_MS);
  }

  function stopPolling() {
    if (timerId !== null) {
      clearIntervalFn(timerId);
      timerId = null;
    }
  }

  slots.provide("header.status", {
    id: "health",
    order: 50,
    render(container) {
      const slotWrap = el("div", { class: "health-slot" });
      labelEl = el(
        "span",
        { class: "status-pill__label", role: "status", "aria-live": "polite" },
        isMock ? "Demo mode" : "Checking...",
      );
      const dotEl = el("span", { class: "status-pill__dot", "aria-hidden": "true" });

      const initial = isMock
        ? {
            modifier: "demo",
            label: "Demo mode",
            title: "Demo mode (mock LLM)",
            ariaLabel: "Demo mode (mock LLM)",
          }
        : {
            modifier: "checking",
            label: "Checking...",
            title: "Checking story engine status. Click to re-check.",
            ariaLabel: "Checking story engine status. Click to re-check.",
          };

      pillBtn = el(
        "button",
        {
          type: "button",
          class: `status-pill status-pill--${initial.modifier}`,
          title: initial.title,
          "aria-label": initial.ariaLabel,
        },
        dotEl,
        labelEl,
      );
      lastStateKey = `${initial.modifier}:${initial.label}`;

      on(pillBtn, "click", () => {
        if (!isMock) checkNow();
      });

      mount(slotWrap, pillBtn);
      if (container && typeof container.appendChild === "function") {
        container.appendChild(slotWrap);
      }

      if (!isMock) {
        checkNow();
        startPolling();
      }

      return slotWrap;
    },
  });

  if (!isMock && doc?.addEventListener) {
    const onVisibilityChange = () => {
      if (doc.visibilityState === "hidden") {
        stopPolling();
      } else {
        checkNow();
        startPolling();
      }
    };
    doc.addEventListener("visibilitychange", onVisibilityChange);
    unsubVisibility = () => doc.removeEventListener("visibilitychange", onVisibilityChange);
  }

  return () => {
    disposed = true;
    stopPolling();
    unsubVisibility?.();
    unsubVisibility = null;
  };
}
