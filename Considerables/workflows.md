# workflows.md — How to run, checkpoint, and debug

## 1. Running a phase
Prompt template (copy, change only the phase number):
```
Read agents.md, context.md, architecture.json, memory.md, workflows.md in that order.
Execute Phase <N> from architecture.json only. Follow the time-box in agents.md section 9.
End with: checks run, memory.md updated, a summary of 5 lines or fewer.
```
Steps inside a phase:
1. Read the phase's `goal`, `files`, `done_when` in `architecture.json`.
2. Write each file once, completely, with its 5-line header.
3. Run the phase checks once for the whole group of files.
4. Fix in a batch, re-run once.
5. Update `memory.md` (status table, decisions, assumptions, issues).
6. Stop. Do not start the next phase.

## 2. Local run (no build step)
- Serve: `python -m http.server 8000` from the project root, open `http://localhost:8000`.
- Unit tests: `node --test tests/`
- Default config uses `LLM_PROVIDER: "mock"` and the local db/storage providers, so the site works with no internet.

## 3. Checkpoint (end of every phase)
- [ ] Site loads with no console errors
- [ ] `node --test tests/` passes
- [ ] Every new code file has an accurate 5-line header
- [ ] No provider imported outside `js/adapters/`
- [ ] No secret in any file
- [ ] `memory.md` updated
- [ ] Summary of 5 lines or fewer

## 4. Gateway workflow (Colab, 4 cells)
1. **Install:** llama.cpp server build and Python deps.
2. **Load models:** download GGUF files by variable names set at the top of this cell; start `llama-server` on localhost.
3. **Gateway:** FastAPI app that verifies the Supabase JWT, applies CORS allowlist, rate limit, GPU lock, and proxies to `llama-server`. Exposes `/health` and `/v1/chat/completions`.
4. **Tunnel:** start the free tunnel, write the public URL to Supabase `backend_config`, print it, keep alive.
Secrets come from Colab Secrets only. Restart flow: Runtime restart, run cells 1 to 4, the frontend picks up the new URL by itself.

## 5. Debugging order
1. Reproduce with `LLM_PROVIDER: "mock"`. If the bug disappears, it is in the gateway or model, not the UI.
2. Check `/health` response and the `backend_config` URL.
3. Check the browser network tab: status, CORS, SSE framing.
4. Check Supabase RLS: a silent empty result usually means a policy block, not missing data.
5. Diagnose the cause before retrying. Do not repeat the same fix with different wording.
6. After a fix: add a one-line Lesson to `memory.md`, and a test if the logic is pure.

## 6. Swapping the model
Change `LLM_MODEL` in `js/config.js` (`base` or `tenglish`). The gateway maps the name to a loaded GGUF. No other file changes. If `tenglish` fails its checks, set it back to `base`.

## 7. Memory file protocol
- Status table: one row per phase (`todo`, `doing`, `done`, `blocked`).
- Decisions: one line each, dated.
- Known Issues / Lessons: root cause plus the new standing check.
- Keep the file short. Roll old entries into one summary line.
