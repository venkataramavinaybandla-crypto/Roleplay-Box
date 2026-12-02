# memory.md — Roleplay Box state

## Phase status
| Phase | Name | Status |
|---|---|---|
| P0 | Scaffold, config, mock adapters, test harness | done |
| P1 | Design shell from template | done |
| P2 | Characters | todo |
| P3 | Chat core with mock LLM | todo |
| P4 | Context builder and memory | todo |
| P5 | Supabase db, auth, storage | todo |
| P6 | Colab gateway (4 cells) | todo |
| P7 | End-to-end on base model, v1 sign-off | todo |
| P8 | Hardening and moderation | todo |
| P9 | v2: jobs table and worker | todo |
| P10 | v2: TTS | todo |
| P11 | v2: voices per character, v2 sign-off | todo |
| P12 | v3: image endpoint and GPU lock | todo |
| P13 | v3: scene-to-image and gallery | todo |
| P14 | v3: deploy to Vercel, final checks | todo |

## Decisions
- Docs (`agents.md`, `context.md`, `architecture.json`, `memory.md`, `workflows.md`) live in `Considerables/`, while code is generated at the project root.
- P1 amendment: added `js/adapters/db/local/store.js` to P1's `owns` list in `architecture.json`.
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
- Template folder path: not yet logged.
- P0 assumptions: `js/slots.js` enforces duplicate contribution IDs per slot and exports `resetSlots()` for tests; `js/adapters/index.js` accepts an optional `config` override for testing and caches by `kind:provider`; `js/adapters/db/index.js` returns a Proxy for missing optional domains (`jobs`, `backendConfig`) whose methods throw `NotSupported`.
- P1 assumptions: `auth.js` persists a passwordless `users` map by email so user IDs remain stable across `signOut`/`signIn`; `storage/local.js` rejects leading `/` in paths and encodes binary data via `btoa` for browser/Node portability; `chats.rename` and `memories.add` throw `ValidationError` on empty or over-limit text.

## Known Issues / Lessons
- None yet.

## Open questions
- Where is the design template folder, and what is its entry file?
- Any social login needed, or email only?

## Backlog (not in scope)
- FAISS or pgvector retrieval over memories (abstract lists it as future work).
- Persona consistency evaluation numbers for the report.
