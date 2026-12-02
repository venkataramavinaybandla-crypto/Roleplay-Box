# context.md — Roleplay Box: Step into Any Story

## 1. What we are building
An interactive roleplay website where users chat with customizable AI characters defined by structured character cards, with continuity through reminders, memory, and rolling summaries. Course project: Generative AI and AI Platform Engineering (25CS2207E), Team 29, KL University.

## 2. Versions (additive, each builds on the last)
- **v1 Text agent:** characters, chat, history, memory, summaries.
- **v2 Audio agent:** text to speech for character replies.
- **v3 Image agent:** scene images generated from the story; final polish.
- **Only v3 is deployed.** v1 and v2 are verified locally and on the free backend, never published.

## 3. Build order (fixed)
1. Build the website and the whole system first, designed for external services.
2. Connect it to the **base model** and test end to end.
3. Only when v1 works on the base model, move to v2, then v3.
4. The fine-tuned model is a later drop-in. If the fine-tune fails, the product stays English-only on the base model with zero code changes.

## 4. Core product rules
- A **character card** defines a persona. Fields: name, tagline, avatar, persona, scenario, greeting, example_dialogue, tags, visibility (private/public), creator.
- A **chat** links one user to one character. Messages are stored in order with role (user/assistant) and content.
- **Continuity:** each prompt is built from the card, the rolling summary, saved memories, and the last N messages, trimmed to a token budget.
- **Rolling summary:** when a chat grows past a threshold, older turns are compressed into a summary and kept alongside the recent turns.
- Users can stop generation, regenerate the last reply, and edit or delete their own messages.
- Users can only read and write their own chats and private characters.
- The site is **SFW**. The base model is uncensored, so moderation (input and output) is mandatory before any deploy.
- Languages: English first. Tenglish only if the fine-tune succeeds.

## 5. Model puzzle piece
The LLM is one swappable adapter, chosen by a single config value (`LLM_PROVIDER`: mock | gateway, and `LLM_MODEL`: base | tenglish). The same swap rule applies to database, storage, TTS, and image providers. No page or service may import a provider directly.

## 6. Infrastructure decisions
- **Frontend:** static site, vanilla HTML/CSS/JS ES modules, no build step, Vercel when deployed (same approach as Metaluna).
- **Data:** Supabase free tier (Postgres, Auth, Storage, Realtime). Browser talks to it directly with Row Level Security.
- **Compute:** Colab T4 runs the models behind one gateway, exposed through a free tunnel. Colab is stateless: it holds no user data.
- **Tunnel URL changes every session:** the notebook writes the live URL to Supabase, the frontend reads it on load.
- **Gateway auth:** verifies the user's Supabase JWT. No shared secret is ever placed in frontend code.
- Free-tier limits change. Re-check them before relying on a number.

## 7. Design
- A website template already exists in the project folder (path logged in `memory.md`). Port its look into CSS tokens, do not redesign from scratch.
- Simple yet classy, premium, not overly stylish. Dark glass is fine, loud is not.
- Never use waving or wavy banner headers/footers (capsule-render style), in any README or page.
- Accessible: keyboard operable, readable contrast, reduced-motion respected.

## 8. Standing Rules (add to agents.md, never weaken it)
**Stack**
- Frontend: vanilla JS ES modules, plain CSS with tokens. No framework, no bundler, no npm runtime dependencies. `supabase-js` loads from a pinned CDN URL.
- Gateway: Python in a 4-cell Colab notebook (cells: install, load models, gateway, tunnel and registration). New code replaces old code inside those same 4 cells. Never add cells.
- Tests: Node's built-in `node --test` with `node:assert` for pure logic. No third-party test libraries.

**Design constraints**
- Adapters only. Pages talk to `js/adapters/index.js`, never to a provider file.
- Adding a provider means adding one file and one config value, never editing pages.
- Custom error classes for business failures (LlmError, DbError, GatewayDown). No empty `catch`.
- All user and model text is rendered with `textContent` or a sanitizer. Never raw `innerHTML`.
- Every network call has a timeout, an abort path, and a visible error state.
- No secrets in the repo. Service keys live only in Colab Secrets. The anon key is public by design and safe only with RLS on.

**Scope guards**
- No features beyond sections 2 and 4 of this file. Ideas go to the Backlog in `memory.md`.
