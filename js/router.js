// Role: Hash-based client router loading page modules by filename convention.
// Inputs: Location hash strings, outlet element, base context, and route change callback.
// Output: Parsed route objects, hash navigation, and rendered page DOM with lifecycle signals.
// Threats: Stale async renders, path traversal in hash, missing page modules, leaked listeners.
// Stack: ./dom.js

import { clear, el, mount } from "./dom.js";

const PAGE_RE = /^[a-z0-9-]+$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const loadedStyles = new Set();

export function parseRoute(hash) {
  const raw = typeof hash === "string" ? hash : "";
  const trimmed = raw.startsWith("#") ? raw.slice(1) : raw;
  const qIndex = trimmed.indexOf("?");
  const rawPath = qIndex === -1 ? trimmed : trimmed.slice(0, qIndex);
  const queryStr = qIndex === -1 ? "" : trimmed.slice(qIndex + 1);

  const cleanPath = rawPath.replace(/^\/+/, "").replace(/\/+$/, "");
  if (cleanPath === "") {
    return { page: "home", params: {}, query: new URLSearchParams(queryStr) };
  }

  const segments = cleanPath.split("/");
  if (segments.length > 2) return null;

  const page = segments[0];
  if (!PAGE_RE.test(page)) return null;

  const params = {};
  if (segments.length === 2) {
    const rawId = segments[1];
    if (/%2f/i.test(rawId) || !ID_RE.test(rawId)) {
      return null;
    }
    params.id = rawId;
  }

  return { page, params, query: new URLSearchParams(queryStr) };
}

export function navigate(path) {
  const normalized = path.startsWith("#") ? path : `#${path.startsWith("/") ? path : `/${path}`}`;
  if (window.location.hash !== normalized) {
    window.location.hash = normalized;
  } else {
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  }
}

function ensureStyle(href) {
  if (loadedStyles.has(href) || document.querySelector(`link[rel="stylesheet"][href="${href}"]`)) {
    loadedStyles.add(href);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const link = el("link", { rel: "stylesheet", href });
    const timer = setTimeout(resolve, 3000);
    const done = () => {
      clearTimeout(timer);
      loadedStyles.add(href);
      resolve();
    };
    link.addEventListener("load", done, { once: true });
    link.addEventListener("error", done, { once: true });
    document.head.appendChild(link);
  });
}

function renderNotFound() {
  return el(
    "section",
    { class: "empty-state" },
    el("h1", null, "Page not built yet"),
    el("p", { class: "status-line" }, "This route does not exist or is scheduled for a later phase."),
    el("a", { class: "btn btn--primary", href: "#/" }, "Back to Home"),
  );
}

function renderError(err, onRetry) {
  return el(
    "section",
    { class: "error-state" },
    el("h1", { class: "error-state__title" }, "Could not load page"),
    el("p", { class: "status-line" }, err?.message || "An unexpected error occurred."),
    el(
      "div",
      { class: "row" },
      el("button", { type: "button", class: "btn btn--secondary", onClick: onRetry }, "Retry"),
      el("a", { class: "btn btn--ghost", href: "#/" }, "Home"),
    ),
  );
}

export function startRouter({ outlet, ctxBase = {}, onRoute } = {}) {
  const liveRegion = el("div", { class: "sr-only", "aria-live": "polite" });
  document.body.appendChild(liveRegion);

  let navToken = 0;
  let activeController = null;

  function setTitle(title) {
    const full = title ? `${title} — Roleplay Box` : "Roleplay Box — Step into Any Story";
    document.title = full;
    liveRegion.textContent = full;
  }

  async function handleRoute() {
    const token = ++navToken;
    if (activeController) activeController.abort();
    activeController = new AbortController();

    const route = parseRoute(window.location.hash);
    if (!route) {
      clear(outlet);
      mount(outlet, renderNotFound());
      setTitle("Not found");
      onRoute?.(null);
      return;
    }

    let mod;
    try {
      mod = await import(`./pages/${route.page}.js`);
    } catch {
      if (token !== navToken) return;
      clear(outlet);
      mount(outlet, renderNotFound());
      setTitle("Not found");
      onRoute?.(route);
      return;
    }

    if (token !== navToken) return;

    if (Array.isArray(mod.styles)) {
      await Promise.all(mod.styles.map(ensureStyle));
    }
    if (token !== navToken) return;

    try {
      const ctx = {
        ...ctxBase,
        params: route.params,
        query: route.query,
        navigate,
        signal: activeController.signal,
        setTitle,
      };
      const view = await mod.default(ctx);
      if (token !== navToken) return;

      clear(outlet);
      mount(outlet, view);
      setTitle(mod.title || route.page);

      const heading = outlet.querySelector("h1, h2") || outlet;
      if (!heading.hasAttribute("tabindex")) {
        heading.setAttribute("tabindex", "-1");
      }
      heading.focus({ preventScroll: true });
      window.scrollTo(0, 0);
      onRoute?.(route);
    } catch (err) {
      if (token !== navToken || err?.name === "AbortError") return;
      console.error(err);
      clear(outlet);
      mount(outlet, renderError(err, handleRoute));
      setTitle("Error");
    }
  }

  window.addEventListener("hashchange", handleRoute);
  handleRoute();

  return () => {
    window.removeEventListener("hashchange", handleRoute);
    if (activeController) activeController.abort();
    liveRegion.remove();
  };
}
