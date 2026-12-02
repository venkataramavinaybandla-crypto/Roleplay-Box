// Role: Application bootstrapper loading features, shell layout, and hash router.
// Inputs: #app DOM container, config, slots, manifest loader, adapters, header, router.
// Output: Mounted app shell in #app and active hash router.
// Threats: Feature load failure blocking startup, unhandled rejections, leaking globals on window.
// Stack: ./config.js, ./dom.js, ./slots.js, ./features/manifest.js, ./adapters/index.js, ./components/header.js, ./router.js

import { config } from "./config.js";
import { clear, el, mount } from "./dom.js";
import * as slots from "./slots.js";
import { loadFeatures } from "./features/manifest.js";
import { getAdapter } from "./adapters/index.js";
import { createHeader } from "./components/header.js";
import { navigate, startRouter } from "./router.js";

export async function boot() {
  await loadFeatures({ config, slots, adapters: { getAdapter } });

  const root = document.getElementById("app");
  if (!root) return;

  const header = createHeader({ navigate, config });
  const main = el("main", { id: "view", tabindex: "-1" });
  const footer = el(
    "footer",
    { class: "site-footer" },
    el(
      "div",
      { class: "site-footer__inner" },
      el("span", null, "Roleplay Box — Step into Any Story"),
      el("span", null, "SFW literary roleplay"),
    ),
  );

  const shell = el("div", { class: "app-shell" }, header.node, main, footer);
  clear(root);
  mount(root, shell);

  startRouter({
    outlet: main,
    ctxBase: { config, slots, adapters: { getAdapter } },
    onRoute: (route) => header.setActive(route?.page || ""),
  });
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  window.addEventListener("unhandledrejection", (event) => {
    console.error("Unhandled promise rejection:", event.reason);
  });

  window.addEventListener("error", (event) => {
    console.error("Unhandled error:", event.error || event.message);
  });

  boot();
}
