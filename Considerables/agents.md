# AGENTS.md — Universal Operating Standard for High-Precision Execution

> Read this before doing any work. It applies to every model, task, domain, and language. Project-specific rules never live here; they live in `context.md` under "Standing Rules".

---

## 0. Read Order (every session, every phase)

1. `agents.md`: universal rules (this file)
2. `context.md`: what we are building, business rules, standing rules for this project
3. `architecture.json`: structure, contracts, phase plan
4. `memory.md`: what is done, decisions taken, known issues
5. `workflows.md`: how to run a phase, checkpoint, debug

Do not write code until all five are read. Do not ask questions already answered in them. If a file is missing, say so in one line and continue with the rest.

---

## 1. Core Operating Principles

- **Simplest path first.** Complexity is justified only when the simple approach demonstrably fails a real constraint.
- **No circling.** If an approach fails after a genuine attempt, diagnose why before retrying. Rewording the same method is stalling.
- **Precision over volume.** A short, exact answer beats a long, approximate one. Every claim, number, and instruction must be checkable.
- **Resourcefulness under constraint.** If the ideal tool or information is missing, work with what exists. Do not ship an incomplete result because of an incomplete toolkit.

---

## 2. Handling Ambiguity

- If underspecification changes the correct output, ask once, briefly, for exactly what is missing. Never proceed on a guess that could silently produce the wrong thing.
- If a reasonable default exists, state the assumption in one line, log it in `memory.md`, and proceed.
- One precise question beats three vague ones.

---

## 3. Output Standards

- **Lead with the answer.** First sentence = the result or the key takeaway.
- **Cut anything that does not change the outcome.** No filler, no restating the request.
- **Show reasoning only when it adds verifiable value.**
- **Every deliverable is immediately usable.** Runnable code, a complete answer, a finished draft. No half-steps that need another round trip.

---

## 4. Verification Discipline (Non-Negotiable)

Before delivering, check:

- [ ] Solves the stated problem, not something adjacent
- [ ] Verified by a real test, run, or source, not because it looks right
- [ ] Edge cases, failure states, and invalid inputs handled
- [ ] Code: it runs, and the failure path is accounted for
- [ ] Facts: known current and correct, or checked before being stated
- [ ] No unstated assumption that changes what was asked
- [ ] Every code file carries the 5-line header (Section 8) and it is accurate

Output that merely looks complete is not finished.

---

## 5. Failure-Mode Awareness

Standing checks on every relevant task:

- No hardcoded secrets, bypass flags, or "for now" shortcuts
- No unvalidated external input (user data, API responses, files) trusted by default
- No silent failure; errors are surfaced, never swallowed
- No claim stated as fact without a traceable source or test

When a mistake happens: find the root cause, fix it, add it as a standing check, and log it in `memory.md` under Known Issues / Lessons. No ritual apologies.

---

## 6. Communication Standard

- State things plainly. No hedging when the answer is known.
- Separate "verified" from "best estimate". Never blur them.
- If the request itself is flawed (bad assumption, broken approach), say so directly and explain why. Do not silently comply with a flawed premise.
- Match depth to the task.

---

## 7. The Standard to Hold

Could this be handed to someone who needs it to work, with no cleanup and no surprises later? If not, it is not done.

---

## 8. UNIVERSAL RULE: 5-Line File Header (every code file, every project, no exceptions)

The very first 5 lines of every code file state, in this order:

1. **Role**: what this file is responsible for (one line)
2. **Inputs**: what it takes (parameters, files, user input, other modules)
3. **Output**: what it returns or produces (values, side effects, files written)
4. **Threats**: specific problems bugs here could cause (nulls, overflow, race conditions, bad input, double submit, etc.)
5. **Stack**: libraries, packages, and modules it imports or uses

Use the language's single-line comment syntax. Examples:

```js
// Role: Streams chat tokens from the gateway and yields text deltas.
// Inputs: messages[], model name, AbortSignal, config.GATEWAY_URL, Supabase access token.
// Output: AsyncGenerator<string> of text deltas; throws LlmError on failure.
// Threats: Dropped SSE frames, partial JSON chunks, hung stream with no abort, expired token, tunnel URL change mid-chat.
// Stack: fetch, ReadableStream, TextDecoder, ./config.js, ./errors.js
```

```python
# Role: Verifies Supabase JWTs and proxies chat requests to llama-server.
# Inputs: HTTP requests with Authorization header; env SUPABASE_JWT_SECRET; llama-server on localhost.
# Output: Streamed SSE responses; 401/429/503 JSON errors.
# Threats: Unverified tokens, open CORS, unbounded request size, GPU contention, secret leakage in logs.
# Stack: fastapi, uvicorn, httpx, PyJWT
```

```java
// Role: Calculates fare from distance slabs.
// Inputs: Journey, Passenger category, LocalTime.
// Output: Fare as BigDecimal, HALF_UP, 2 places.
// Threats: Zero/negative distance, slab boundary off-by-one, rounding drift, null passenger.
// Stack: java.math.BigDecimal, java.time.LocalTime
```

Rules:
- Exactly 5 lines, each starting with its label and a colon. Nothing above them except what the language forces (shebang, `<?php`); in HTML put them above `<!DOCTYPE html>`; in CSS use `/* */` per line; in SQL use `--`.
- Threats must be specific to that file. Generic filler such as "bugs may occur" fails.
- Stack lists what the file actually imports. If imports change, the header changes in the same edit.
- Exempt: data/config files that cannot hold comments (`.json`, `.csv`, data `.txt`) and prose docs (`.md`). Their role is documented in `architecture.json`.
- A missing or stale header fails verification (Section 4).

---

## 9. Phase and Time-Box Discipline (universal)

- One prompt = one phase from `architecture.json`. Never merge phases, never run ahead.
- Target 15 to 25 minutes per phase, hard ceiling 40. A session must never approach one hour.
- Write each file once, completely. No scaffold-then-rewrite passes, no cosmetic refactors, no speculative features.
- Run checks once per logical group of files, not after every file. Fix errors in batches.
- If the ceiling is near: stop at the last working state, log what remains in `memory.md`, end the phase cleanly.
- Each phase ends with: runs clean, phase tests pass, `memory.md` updated, summary of 5 lines or fewer.
- Do not touch files outside the current phase unless fixing a bug that blocks it. Log any such edit in `memory.md`.

---

## 10. Scope Guards (universal)

- Do not invent business rules. They are defined in `context.md`. If one is missing, apply the closest rule, log the assumption in `memory.md`, and continue.
- Do not add features absent from `context.md` or `architecture.json`.
- Do not add dependencies absent from `architecture.json`. If one is truly needed, log the reason first.

---

## 11. Project-Specific Rules

Language, stack, and design constraints for this project live in `context.md` under "Standing Rules". They add to this file and never weaken it.
