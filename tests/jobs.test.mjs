// Role: Unit tests for local and Supabase jobs domain adapters and Realtime/polling fallback.
// Inputs: Node test runner, assert, local/supabase jobs adapters, and mocked Supabase client.
// Output: Pass/fail assertions for CRUD, cancel, validation, mock worker, and Realtime/polling.
// Threats: Leaked timers or polling intervals, cross-test memory store state, unmapped errors.
// Stack: node:test, node:assert/strict, ../js/errors.js, ../js/adapters/db/index.js, ../js/adapters/db/local/store.js, ../js/adapters/db/local/auth.js, ../js/adapters/db/local/jobs.js, ../js/adapters/db/supabase/client.js, ../js/adapters/db/supabase/jobs.js

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import { DbError, Unauthorized, ValidationError } from "../js/errors.js";
import { getDb } from "../js/adapters/db/index.js";
import { resetMemoryStore } from "../js/adapters/db/local/store.js";
import localAuth from "../js/adapters/db/local/auth.js";
import localJobs, { setMockWorkerDelayForTests } from "../js/adapters/db/local/jobs.js";
import { resetClient, setClientForTests } from "../js/adapters/db/supabase/client.js";
import supabaseJobs, { setPollIntervalForTests } from "../js/adapters/db/supabase/jobs.js";

const UUID_1 = "11111111-1111-4111-8111-111111111111";
const UUID_2 = "22222222-2222-4222-8222-222222222222";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("P12 local jobs adapter", () => {
  beforeEach(() => {
    resetMemoryStore();
    setMockWorkerDelayForTests(15);
  });

  afterEach(() => {
    setMockWorkerDelayForTests(25);
  });

  it("validates kind, payload shape, and payload size cap", async () => {
    await assert.rejects(
      () => localJobs.create({ kind: "video", payload: {} }),
      (e) => e instanceof ValidationError,
    );
    await assert.rejects(
      () => localJobs.create({ kind: "tts", payload: ["not", "an", "object"] }),
      (e) => e instanceof ValidationError,
    );
    await assert.rejects(
      () => localJobs.create({ kind: "tts", payload: { text: "x".repeat(33000) } }),
      (e) => e instanceof ValidationError,
    );
  });

  it("runs simulated mock worker queued -> running -> done and notifies subscribers", async () => {
    const events = [];
    const job = await localJobs.create({ kind: "tts", payload: { text: "Hello", voice: "aria" } });
    assert.equal(job.status, "queued");

    const unsub = localJobs.subscribe(job.id, (updated) => {
      events.push(updated.status);
    });

    await sleep(80);
    unsub();

    const finalJob = await localJobs.get(job.id);
    assert.equal(finalJob.status, "done");
    assert.equal(finalJob.attempts, 1);
    assert.ok(finalJob.result.audio_url.startsWith("data:audio/wav;base64,"));
    assert.equal(finalJob.result.voice, "aria");
    assert.deepEqual(events, ["running", "done"]);
  });

  it("enforces owner isolation, list filters, and cancel rules", async () => {
    await localAuth.signUp("alice@example.com", "secret123");
    setMockWorkerDelayForTests(200);
    const j1 = await localJobs.create({ kind: "image", payload: { prompt: "castle" } });
    const canceled = await localJobs.cancel(j1.id);
    assert.equal(canceled.status, "canceled");

    await assert.rejects(
      () => localJobs.cancel(j1.id),
      (e) => e instanceof ValidationError && e.code === "invalid_state",
    );

    const listed = await localJobs.list({ status: "canceled", limit: 10 });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, j1.id);

    await localAuth.signUp("bob@example.com", "secret123");
    await assert.rejects(
      () => localJobs.get(j1.id),
      (e) => e instanceof DbError && e.code === "not_found",
    );
    assert.deepEqual(await localJobs.list(), []);
  });

  it("loads jobs domain via getDb({ provider: 'local' })", async () => {
    const db = await getDb({ provider: "local" });
    assert.equal(typeof db.jobs.create, "function");
    assert.equal(typeof db.jobs.subscribe, "function");
  });
});

describe("P12 supabase jobs adapter", () => {
  beforeEach(() => {
    resetClient();
    setPollIntervalForTests(20);
  });

  afterEach(() => {
    resetClient();
    setPollIntervalForTests(3000);
  });

  it("requires auth on create/cancel and validates inputs", async () => {
    setClientForTests({
      auth: { getSession: async () => ({ data: { session: null }, error: null }) },
    });
    await assert.rejects(
      () => supabaseJobs.create({ kind: "tts", payload: { text: "hi" } }),
      (e) => e instanceof Unauthorized,
    );
    await assert.rejects(
      () => supabaseJobs.cancel(UUID_1),
      (e) => e instanceof Unauthorized,
    );
    await assert.rejects(
      () => supabaseJobs.get("bad-uuid"),
      (e) => e instanceof DbError && e.code === "not_found",
    );
  });

  it("creates, gets, lists, and cancels jobs with mocked client", async () => {
    const row = {
      id: UUID_1,
      user_id: UUID_2,
      kind: "tts",
      status: "queued",
      payload: { text: "hi" },
      result: null,
      error: null,
      attempts: 0,
      created_at: "2026-01-01T00:00:00Z",
    };

    const fakeClient = {
      auth: { getSession: async () => ({ data: { session: { user: { id: UUID_2 } } }, error: null }) },
      from(table) {
        assert.equal(table, "jobs");
        return {
          insert(vals) {
            assert.deepEqual(vals, { kind: "tts", payload: { text: "hi" } });
            return {
              select: () => ({
                single: async () => ({ data: row, error: null }),
              }),
            };
          },
          select() {
            const chain = {
              _status: null,
              eq(col, val) {
                if (col === "id") {
                  return {
                    maybeSingle: async () => ({ data: val === UUID_1 ? row : null, error: null }),
                  };
                }
                if (col === "status") chain._status = val;
                return chain;
              },
              order() {
                return chain;
              },
              limit() {
                const res = {
                  data: chain._status ? [row].filter((r) => r.status === chain._status) : [row],
                  error: null,
                };
                chain.then = (resolve, reject) => Promise.resolve(res).then(resolve, reject);
                return chain;
              },
            };
            return chain;
          },
          update(patch) {
            assert.deepEqual(patch, { status: "canceled" });
            return {
              eq() {
                return {
                  eq() {
                    return {
                      select: () => ({
                        maybeSingle: async () => ({
                          data: { ...row, status: "canceled" },
                          error: null,
                        }),
                      }),
                    };
                  },
                };
              },
            };
          },
        };
      },
    };

    setClientForTests(fakeClient);
    const created = await supabaseJobs.create({ kind: "tts", payload: { text: "hi" } });
    assert.equal(created.id, UUID_1);

    const fetched = await supabaseJobs.get(UUID_1);
    assert.equal(fetched.kind, "tts");

    const listed = await supabaseJobs.list({ status: "queued", limit: 10 });
    assert.equal(listed.length, 1);

    const canceled = await supabaseJobs.cancel(UUID_1);
    assert.equal(canceled.status, "canceled");
  });

  it("subscribes via Realtime and falls back to polling on channel error", async () => {
    let pgHandler = null;
    let statusHandler = null;
    let removedChannel = false;
    let pollCount = 0;

    const fakeChannel = {
      on(_event, filter, cb) {
        assert.equal(filter.table, "jobs");
        assert.equal(filter.filter, `id=eq.${UUID_1}`);
        pgHandler = cb;
        return fakeChannel;
      },
      subscribe(cb) {
        statusHandler = cb;
        cb("SUBSCRIBED", null);
        return fakeChannel;
      },
    };

    const fakeClient = {
      channel: () => fakeChannel,
      removeChannel: () => {
        removedChannel = true;
      },
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => {
              pollCount += 1;
              return { data: { id: UUID_1, status: "done" }, error: null };
            },
          }),
        }),
      }),
    };

    setClientForTests(fakeClient);
    const seen = [];
    const unsub = supabaseJobs.subscribe(UUID_1, (row) => seen.push(row.status));

    await sleep(10);
    pgHandler({ new: { id: UUID_1, status: "running" } });
    assert.deepEqual(seen, ["running"]);

    statusHandler("CHANNEL_ERROR", new Error("socket closed"));
    await sleep(55);
    unsub();

    assert.equal(removedChannel, true);
    assert.ok(pollCount >= 1);
    assert.ok(seen.includes("done"));
  });

  it("loads jobs domain via getDb({ provider: 'supabase' })", async () => {
    const db = await getDb({ provider: "supabase" });
    assert.equal(typeof db.jobs.create, "function");
    assert.equal(typeof db.jobs.cancel, "function");
  });
});
