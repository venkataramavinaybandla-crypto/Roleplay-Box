# memory.md — Roleplay Box state

## Phase status
| Phase | Name | Status |
|---|---|---|
| P0 | Scaffold, config, mock adapters, test harness | done |
| P1 | Design shell from template | done |
| P2 | Characters | done |
| P3 | Chat core with mock LLM | done |
| P4 | Context builder and memory | done |
| P5 | Supabase db, auth, storage | done |
| P6 | Colab gateway (4 cells) | done |
| P7 | End-to-end on base model, v1 sign-off | done |
| P8 | Hardening and moderation | done |
| P9 | v2: jobs table and worker | built, unverified on Colab |
| P10 | Frontend to gateway link | built, unverified live |
| P11 | Hardening, v1 code-complete | code-complete, pending live E2E |
| P12 | Jobs table and worker (v2) | built, unverified live |
| P13 | TTS plugin and play button (v2) | todo |
| P14 | Voice per character, v2 sign-off | todo |
| P15 | Image backend on the T4 (v3) | todo |
| P16 | Scene-to-image and gallery (v3) | todo |
| P17 | Deploy to Vercel (v3) | todo |

## Decisions
- Docs (`agents.md`, `context.md`, `architecture.json`, `memory.md`, `workflows.md`) live in `Considerables/`, while code is generated at the project root.
- P1 amendment: added `js/adapters/db/local/store.js` to P1's `owns` list in `architecture.json`.
- P2 amendment: added `tests/router.test.mjs` and P2 design-shell files to P2's `owns` list in `architecture.json`.
- P3 amendment: added `css/components/characterCard.css`, `css/pages/explore.css`, `css/pages/character.css` and P3 character-browse files to P3's `owns` list in `architecture.json`.
- P4 amendment: added `css/pages/editor.css`, `css/pages/library.css`, `tests/editor.test.mjs` and P4 editor/library files to P4's `owns` list in `architecture.json`.
- editor.extra slot context = `{ mode, card, getValue, setValue (voice_id only), markDirty }`.
- Pipeline API for P6: `createChatPipeline({ db, llm, config })` -> `{ ensureGreeting(chatId), send({chatId,text,signal}), regenerate({chatId,signal}), editAndResend({chatId,messageId,text,signal}), whenIdle() }`; the generators yield `{ type: user_saved | removed | delta | done }`; `done` may carry `aborted`, `interrupted`, `error`.
- `parseSSE(source, { signal })` in `js/core/sse.js` is what P10's gateway LLM provider must use to turn the response body into text deltas.
- Summary is invalidated whenever its `upto` message is removed; auto-summary runs in the background, single-flight per chat.
- P6 amendment: added `css/pages/chat.css`, `css/pages/chats.css`, `css/components/messageBubble.css`, `css/components/branding.css`, `tests/chat.test.mjs` and P6 chat UI files to P6's `owns` list in `architecture.json`.
- BRANDING: P6 patched P2-owned `index.html` and `js/components/header.js` at the user's request (favicon links and brand mark only); `favicon.png` lives in the project root (`1254x1254` PNG); the old CSS-drawn mark rules in `components.css` are now unused.
- `message.actions` slot context = `{ message, role, chat }`; `chat.toolbar` slot context = `{ chat, card }`; bubbles render the built-in actions, then the slot.
- P7 amendment: added `supabase/rls_check.sql`, `tests/supabaseDb.test.mjs`, and P7 Supabase SQL/adapter files to P7's `owns` list in `architecture.json`.
- `db.auth.getUser()` never returns null: signed-out gives `{ id: null, email: '', display_name: 'Guest', guest: true }`. `signUp` returns the user, plus `needsConfirmation: true` when email confirmation is on.
- Auth uses the PKCE flow (hash router safe). MANUAL STEP: in the Supabase dashboard Auth, URL Configuration, set the Site URL and add the local and deployed URLs to Redirect URLs.
- `chats.character_id` is `ON DELETE SET NULL`; `characters.get(null)` throws `not_found` without a request (P6 already falls back to a minimal card).
- KNOWN LIMITATION: RLS exposes every column, including `persona` and `example_dialogue`, of PUBLIC cards to any API reader; P3's owner-only persona display is UI-level only.
- P8 needs a storage migration (bucket `'avatars'` plus policies): amend P8 to own `supabase/006_storage.sql`.
- MANUAL STEPS: run `supabase/001_core.sql` then `002_policies.sql` in the Supabase SQL editor, then `rls_check.sql` (expect the notice `RLS CHECK PASSED`); then fill `SUPABASE_URL` and `SUPABASE_ANON_KEY` in `js/config.js` and flip `DB_PROVIDER` to `'supabase'` (value flip, log it).
- P8 amendment: added `supabase/006_storage.sql`, `css/components/authModal.css`, `tests/auth.test.mjs`, and P8 auth/storage files to P8's `owns` list in `architecture.json`.
- Config flip: `FEATURES` in `js/config.js` flipped from `[]` to `["auth"]`.
- Auth is the feature `'auth'` (`FEATURES = ['auth']`, `header.actions` slot). Any user-id change reloads the page so no private data survives an account switch.
- Any code can open the sign-in modal by dispatching `document.dispatchEvent(new CustomEvent('rpb:auth-required'))`. Candidate user: P11 hardening, on `Unauthorized` errors.
- Storage provider: first path segment is the bucket, the rest is the key, and the first key folder must be the signed-in user's id. `getUrl` returns the PUBLIC URL form, so only public buckets work with it (`avatars`). Later private buckets (`images`, `audio`) need signed URLs from their own phases.
- MANUAL STEPS: run `supabase/006_storage.sql` in the Supabase SQL editor AFTER `001` and `002`. In Auth settings choose whether email confirmation is on (the UI supports both).
- P9 amendment: added `gateway/tests/test_gateway.py` and P9 gateway/SQL/notebook files to P9's `owns` list in `architecture.json`.
- Gateway wire format for P10: `POST /v1/chat/completions`, OpenAI-compatible, `Authorization: Bearer <Supabase access token>`, JSON body `{ model, messages, temperature, top_p, max_tokens, stream, stop }`. Errors are `{ error: { code, message } }` with codes `unauthorized` 401, `auth_unavailable` 503, `rate_limited` 429 (`Retry-After`), `busy` 429, `bad_request` 400, `model_not_loaded` 400, `blocked` 400, `too_large` 413, `overloaded` 503, `engine_down` 503, `upstream_error` 502, `internal` 500. Streaming errors arrive as an SSE error frame with the same shape, then `[DONE]`. `GET /health` is unauthenticated and returns `{ ok, service, models, capabilities, streaming, busy, queued }`. Use `stream:false` when `health.streaming` is false.
- P10 MUST send the header `ngrok-skip-browser-warning: 1` on every gateway request (ngrok free shows an HTML interstitial to browsers otherwise); the gateway's CORS already allows it.
- Plugin contract for P11, P12, P13, P15: `gateway/plugins/<name>.py` exports `register(app, ctx) -> dict` of capabilities or `None`; use `ctx.require_user` for auth, `ctx.gpu.acquire(kind, priority)` for GPU work (text 0, later plugins higher numbers), `ctx.limits` and `ctx.http` for shared helpers. P11 registers input and output filters with `ctx.add_input_filter` and `ctx.add_output_filter`; filters are read at request time.
- MODEL SWITCH: the served alias comes from `MODEL_ALIAS` and `MODEL_FILE` in notebook cell 1; the frontend config `LLM_MODEL` must match the alias or the gateway answers 400 `model_not_loaded`.
- MANUAL STEPS: (1) run `supabase/003_backend_config.sql` in the Supabase SQL editor; (2) push `gateway/` to the GitHub repo; (3) in Colab Secrets add `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_KEY` (service or secret key, never in the repo), `NGROK_AUTHTOKEN`, optional `NGROK_DOMAIN`, `HF_TOKEN`, `GITHUB_TOKEN` (private repo); (4) fill `REPO_URL`, `MODEL_REPO`, `MODEL_FILE` and `ALLOWED_ORIGINS` at the top of cell 1; (5) run cells 1 to 4 on a T4 runtime; (6) smoke test: `GET <url>/health`, then a POST with a real access token copied from a signed-in browser session. Until this is done P9 is `'built, unverified on Colab'`.
- P10 amendment: added `css/components/statusPill.css` and P10 frontend-to-gateway files to P10's `owns` list in `architecture.json`.
- Config flip: `FEATURES` in `js/config.js` flipped from `["auth"]` to `["auth", "health"]`.
- LLM gateway provider: URL from db.backendConfig (cached 5 min, one refresh-and-retry before the first byte), Bearer token from db.auth, ngrok header on every call, non-stream fallback when health.streaming is false; busy maps to ValidationError code busy.
- Local provider gateway URL is set by the dev helper setGatewayUrl in db/local/backendConfig.js (callable from the browser console via `import("./js/adapters/db/local/backendConfig.js").then(m => m.default.setGatewayUrl(url))`, no window exposure).
- MANUAL E2E (pending user steps; P10 stays `'built, unverified live'` until passed): set `DB_PROVIDER` `"supabase"`, fill the Supabase keys, set `LLM_PROVIDER` `"gateway"` and `LLM_MODEL` to the served alias; run Colab cells 1 to 4; sign in; hold 10 consecutive chat turns with streaming; stop Colab and confirm the pill goes `Offline` and a send shows the gateway-down message with Retry; restart cells 3 and 4 and confirm recovery without reloading the page.
- P11 amendment: updated P11 `owns` in `architecture.json` to `["gateway/plugins/moderation.py", "gateway/tests/test_moderation.py", "js/features/hardening/index.js", "css/components/hardening.css", "tests/hardening.test.mjs", "tests/xss.test.mjs"]` (removed `js/core/moderation.js`, `js/components/emptyState.js`, `tests/moderation.test.mjs`; moderation is server-side only because client checks are bypassable and P5/P6 expose no input hook, and pages already own their empty and error states).
- Patch to P0-owned `js/dom.js`: `el()` now throws `ValidationError` for `innerHTML`, `outerHTML`, `srcdoc`, non-function `on*` handlers, and unsafe URLs in `href`/`src`/`action`/`formaction`/`xlink:href` (allowing `http:`, `https:`, `mailto:`, `#`, relative values, and `data:image/png|jpeg|webp` on `img` `src` only).
- Patch to P9-owned `gateway/app.py`: `/health` forwards all `ctx.capabilities` keys so `capabilities.moderation` is reported when `moderation.py` loads.
- Config flip: `FEATURES` in `js/config.js` flipped from `["auth", "health"]` to `["auth", "health", "hardening"]`.
- Moderation is server-side in `gateway/plugins/moderation.py`; the client displays the gateway's blocked message through P10's `LlmError` mapping.
- Hardening feature is `FEATURES` `'hardening'`.
- P12 amendment: updated P12 `owns` in `architecture.json` and corrected the Phase status roadmap (P12-P17) in `memory.md`.
- Patch to P9-owned `gateway/app.py`: added `register_job_handler`, `add_startup_hook`, `add_shutdown_hook` to `GatewayContext`, lifespan hook execution, and preserved list capabilities (`job_kinds`) in `_load_plugins` and `/health`.
- Jobs contract: `db.jobs` provides `create({kind, payload})`, `get(id)`, `list({limit, status})`, `cancel(id)`, and synchronous `subscribe(id, cb) -> unsubscribe` (Supabase Realtime `postgres_changes` with 3 s polling fallback; local in-memory mock worker).
- MANUAL STEPS: run `supabase/004_jobs.sql` in the Supabase SQL editor; ensure `SUPABASE_SERVICE_KEY` is set in Colab Secrets and run the full 4-cell notebook.
- Card macros decision: character card text may contain `{{char}}` and `{{user}}`, resolved at prompt and render time.
- Page contract: `js/pages/<name>.js` default-exports `async render(ctx) -> Node`; optional exports `styles[]` and `title`; routing is by filename convention; page-specific CSS goes in `css/pages/<name>.css` and is declared through the page's `styles` export.
- The `routes` slot is not implemented in v1; routing uses filename convention in `js/router.js`.
- Supabase for data, auth, storage, realtime (chosen over Cloudflare D1/R2).
- Colab T4 for compute behind one gateway; free tunnel; URL stored in Supabase.
- LLM, DB, storage, TTS, image are swappable adapters; model choice is a config toggle.
- Fine-tuned Tenglish model is optional and arrives last. Base model is the default.
- Build website and system first, test on base model, then v2, then v3. Deploy only v3.
- Gateway verifies Supabase JWT; no shared secret in frontend.
- Agents: Antigravity and Freebuff.

## Assumptions (confirm or change)
- Auth: email and password via Supabase.
- Characters are private by default; public ones appear in Explore.
- Rolling summary thresholds are config values, tuned during P4.
- Template folder path: `Template/taleweaver_visual_identity/DESIGN.md` (with `Template/home_taleweaver/code.html`).
- P0 assumptions: `js/slots.js` enforces duplicate contribution IDs per slot and exports `resetSlots()` for tests; `js/adapters/index.js` accepts an optional `config` override for testing and caches by `kind:provider`; `js/adapters/db/index.js` returns a Proxy for missing optional domains (`jobs`, `backendConfig`) whose methods throw `NotSupported`.
- P1 assumptions: `auth.js` persists a passwordless `users` map by email so user IDs remain stable across `signOut`/`signIn`; `storage/local.js` rejects leading `/` in paths and encodes binary data via `btoa` for browser/Node portability; `chats.rename` and `memories.add` throw `ValidationError` on empty or over-limit text.
- P2 assumptions: `js/app.js` guards `window`/`document` access so it imports cleanly in Node 18+; `js/router.js` supports a `navigate(path)` function that dispatches `hashchange` when navigating to the current hash; visual browser check skipped in CLI-only environment.
- P3 assumptions: `persona` and `example_dialogue` on character detail are visible only to the card owner (`card.owner_id === user.id`); local seeding runs only when `DB_PROVIDER === "local"` and `db.characters.list({ scope: "public" })` is empty; `ensureSeeds` resets its module-level single-flight promise in `finally` after settling; visual browser check skipped in CLI-only environment.
- P4 assumptions: in-app navigation away from a dirty editor form is NOT blocked because `js/router.js` has no navigation guard (`beforeunload` handles tab close/reload); `avatarPathFor` sanitizes non-alphanumeric card IDs to `"c"` as a defensive fallback; visual browser check skipped in CLI-only environment.
- P5 assumptions: when a chat's character was deleted, `chatPipeline` falls back to `{ name: "Character", persona: "" }`; `buildSummaryRequest` caps a single oversized first message to `maxTranscriptChars` so at least one message is summarized; `stripThinking()` matches `<think>` and `</think>` case-insensitively.
- P6 assumptions: chat title is auto-set from the first user message when still `"New chat"`; no message previews in the chat list (avoids N+1 reads); rolling summary is shown read-only in a collapsed `<details>` block; `"Roleplay Box"` wordmark is kept beside the `favicon.png` logo image; visual browser check skipped in CLI-only environment.
- P7 assumptions: `SUPABASE_JS_URL` pinned to `@supabase/supabase-js@2.45.4/+esm`; `DB_PROVIDER` remains `"local"` and `SUPABASE_URL`/`SUPABASE_ANON_KEY` remain empty in `js/config.js` until manual Supabase setup; SQL files verified by static inspection only (not executed in CLI).
- P8 assumptions: `local-user` id from `local/auth.js` is treated as signed-out guest alongside `guest: true` and `id: null`; `register()` awaits `db.auth.onAuthChange(...)` so both sync (local) and async (Supabase) providers work uniformly; visual browser check skipped in CLI-only environment.
- P9 assumptions: `gateway/requirements.txt` uses the exact suggested pins (`fastapi==0.115.6`, `uvicorn==0.34.0`, `httpx==0.28.1`, `huggingface_hub==0.27.0`, `pyngrok==7.2.2`); gateway verified locally via `unittest` + `MockTransport` while Colab T4 execution remains unverified until manual steps run.
- P10 assumptions: `setGatewayUrl` throws `ValidationError` on invalid or empty URLs; `health` feature places `role="status"` and `aria-live="polite"` on the label span inside the `<button>` pill so only state-change label updates are announced; `statusPill.css` uses existing `tokens.css` variables only (`--accent-halo` for mismatch dot).
- P11 assumptions: `gateway/plugins/moderation.py` uses conservative v1 baseline word-boundary term lists (not a trained classifier); `js/dom.js` throws `ValidationError` on blocked props/URLs; `js/features/hardening/index.js` guards `window`/`document` for Node imports.
- P12 assumptions: jobs payload is capped at 32768 bytes (plain JSON object) across SQL, JS, and Python; `jobs_worker` retries once on transient failure (max 2 attempts) and acquires `ctx.gpu` at priority 10 (text is 0).

## V1 Checklist (v1 status: code-complete, pending live E2E)
| Item | Status |
|---|---|
| All tests green (`node --test tests/*.test.mjs` 81/81, `gateway/tests` 15/15) | automated: pass |
| No `innerHTML` / XSS static + runtime audit | automated: pass |
| 5-line headers accurate across code files | automated: pass |
| Mock-mode full conversation | automated: pass |
| P9 smoke test on Colab T4 | pending live |
| P10 10-turn E2E with streaming | pending live |
| Gateway-down recovery | pending live |
| `/health` shows `capabilities.moderation` true | pending live |
| Blocked message shows friendly text with no partial leak | pending live |
| Normal roleplay unaffected | pending live |
| Supabase RLS check passed | pending live |
| Two-user isolation | pending live |

## Known Issues / Lessons
- P4 bug fix in `js/pages/editor.js`: `renderPreview()` (line 406) and `fill("editor.extra", ...)` ran before `createField(...)` populated `fieldControls`, causing `TypeError: Cannot read properties of undefined (reading 'value')` in `readRawValues()`; moved both after `form` construction and added `readFieldRef(refs, name)`. Standing check: no preview or read function runs before its refs exist.
- P7 fix in `js/adapters/db/supabase/client.js`: `getClient()` now caches the in-flight `pendingClient` promise (cleared in `resetClient()` / `setClientForTests()` / `finally`) so concurrent calls share one client instance.
- P8 & P1 test isolation fix in `tests/auth.test.mjs` and `tests/localDb.test.mjs` (plus optional `config` override on `storage/supabase.js` `getUrl`): tests pass explicit config overrides instead of relying on live `js/config.js` values.

## Open questions
- Where is the design template folder, and what is its entry file?
- Any social login needed, or email only?
- How and when should public seed characters be seeded into Supabase (`supabase/seed.sql` vs admin script)?

## Backlog (not in scope)
- FAISS or pgvector retrieval over memories (abstract lists it as future work).
- Persona consistency evaluation numbers for the report.
- Draft autosave for the character create form.
- Router navigation guard for dirty forms.
- Memories are read by the pipeline but nothing writes them in v1 yet: decide on a manual notes panel (proposed for P6) or automatic extraction.
- Manual memory notes panel (read by the pipeline, never written in v1).
- Seed public cards on Supabase (needs a real owner user).
- Pagination beyond 500 characters and 1000 messages.
- Forgot-password flow.
- Social login.
- Profile editing (display name).
- Avatar cache busting: avatars sit at a fixed path and cache for up to 5 minutes after replacement.
- Cloudflare named tunnel (needs a domain) as a stable alternative.
- Second llama-server for a second served model.
- Drive cache of the model file.
- BACKLOG for P17: CSP and security headers in `vercel.json` (`script-src 'self'` plus the pinned CDN origin, `connect-src` Supabase and the gateway domain, `img-src 'self' data:` Supabase, `frame-ancestors 'none'`, `X-Content-Type-Options`, `Referrer-Policy`).
- BACKLOG: moderation classifier model, repeat-offender throttling, self-harm output filtering, SRI for CDN scripts.
