// Role: Unit tests for Supabase DB adapter using a chainable fake PostgREST client.
// Inputs: Node test runner, assert, setClientForTests, getDb, and domain modules.
// Output: Pass/fail assertions for whitelisting, RLS mapping, pagination, auth, and wiring.
// Threats: Accidental network calls in tests, leaked singleton state, broken query reversal.
// Stack: node:test, node:assert/strict, ../js/errors.js, ../js/adapters/db/index.js, ../js/adapters/db/supabase/client.js, ../js/adapters/db/supabase/auth.js, ../js/adapters/db/supabase/characters.js, ../js/adapters/db/supabase/chats.js, ../js/adapters/db/supabase/messages.js, ../js/adapters/db/supabase/memories.js

import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { DbError, RateLimited, Unauthorized, ValidationError } from "../js/errors.js";
import { getDb } from "../js/adapters/db/index.js";
import {
  getClient,
  resetClient,
  setClientForTests,
  toAppError,
} from "../js/adapters/db/supabase/client.js";
import auth from "../js/adapters/db/supabase/auth.js";
import characters from "../js/adapters/db/supabase/characters.js";
import messages from "../js/adapters/db/supabase/messages.js";

const U1 = "11111111-1111-4111-8111-111111111111";
const C1 = "22222222-2222-4222-8222-222222222222";
const M1 = "33333333-3333-4333-8333-333333333333";

function makeFakeClient({ session = { user: { id: U1, email: "a@b.com" }, access_token: "tok" }, handler } = {}) {
  const calls = [];
  const authListeners = new Set();

  const client = {
    calls,
    auth: {
      async getSession() {
        return { data: { session }, error: null };
      },
      async signUp(args) {
        calls.push({ op: "signUp", args });
        return handler ? handler({ op: "signUp", args }) : { data: { user: { id: U1, email: args.email }, session: null }, error: null };
      },
      async signInWithPassword(args) {
        calls.push({ op: "signIn", args });
        return { data: { user: { id: U1, email: args.email }, session }, error: null };
      },
      async signOut() {
        calls.push({ op: "signOut" });
        return { error: null };
      },
      onAuthStateChange(cb) {
        authListeners.add(cb);
        return {
          data: {
            subscription: {
              unsubscribe: () => authListeners.delete(cb),
            },
          },
        };
      },
      _emit(ev, sess) {
        for (const cb of authListeners) cb(ev, sess);
      },
    },
    from(table) {
      const rec = { table, ops: [] };
      const builder = {
        select(cols) { rec.ops.push(["select", cols]); return builder; },
        insert(vals) { rec.ops.push(["insert", vals]); return builder; },
        update(vals) { rec.ops.push(["update", vals]); return builder; },
        delete() { rec.ops.push(["delete"]); return builder; },
        eq(k, v) { rec.ops.push(["eq", k, v]); return builder; },
        lt(k, v) { rec.ops.push(["lt", k, v]); return builder; },
        gte(k, v) { rec.ops.push(["gte", k, v]); return builder; },
        overlaps(k, v) { rec.ops.push(["overlaps", k, v]); return builder; },
        order(k, opts) { rec.ops.push(["order", k, opts]); return builder; },
        limit(n) { rec.ops.push(["limit", n]); return builder; },
        single() { rec.ops.push(["single"]); return builder; },
        maybeSingle() { rec.ops.push(["maybeSingle"]); return builder; },
        then(resolve, reject) {
          calls.push(rec);
          return Promise.resolve(handler ? handler(rec) : { data: null, error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
  return client;
}

describe("P7 supabase DB adapter", () => {
  beforeEach(() => {
    resetClient();
  });

  it("missing config throws DbError code config", async () => {
    await assert.rejects(
      () => getClient({ config: { SUPABASE_URL: "", SUPABASE_ANON_KEY: "" } }),
      (e) => e instanceof DbError && e.code === "config",
    );
  });

  it("toAppError maps network, auth, rate limit, and SQL error codes", () => {
    assert.equal(toAppError(new TypeError("Failed to fetch")).code, "network");
    assert.ok(toAppError({ status: 401, message: "JWT expired" }) instanceof Unauthorized);
    assert.ok(toAppError({ status: 429, message: "slow" }) instanceof RateLimited);
    assert.equal(toAppError({ code: "PGRST116" }).code, "not_found");
    assert.equal(toAppError({ code: "22P02" }).code, "not_found");
    assert.equal(toAppError({ code: "42501" }).code, "forbidden");
    assert.ok(toAppError({ code: "23514", message: "check" }) instanceof ValidationError);
    assert.equal(toAppError({ code: "23503" }).code, "invalid_reference");
  });

  it("whitelists character fields, omits undefined, and skips request on invalid UUID", async () => {
    const fake = makeFakeClient({
      handler: () => ({ data: { id: C1, name: "Aria" }, error: null }),
    });
    setClientForTests(fake);

    await assert.rejects(() => characters.get("not-a-uuid"), (e) => e instanceof DbError && e.code === "not_found");
    assert.equal(fake.calls.length, 0);

    await characters.create({ id: "bad", owner_id: "bad", name: "Aria", tagline: undefined, unknown: 1 });
    const inserted = fake.calls[0].ops.find((o) => o[0] === "insert")[1];
    assert.deepEqual(Object.keys(inserted), ["name"]);
  });

  it("maps zero-row update/remove to forbidden when row exists and not_found when missing", async () => {
    let step = 0;
    const fake = makeFakeClient({
      handler: () => {
        step++;
        if (step === 1) return { data: null, error: null };
        if (step === 2) return { data: { id: C1 }, error: null };
        return { data: null, error: null };
      },
    });
    setClientForTests(fake);

    await assert.rejects(() => characters.update(C1, { name: "X" }), (e) => e instanceof DbError && e.code === "forbidden");
    await assert.rejects(() => characters.remove(C1), (e) => e instanceof DbError && e.code === "not_found");
  });

  it("list scope mine is empty when signed out and query filters client-side", async () => {
    const signedOut = makeFakeClient({ session: null });
    setClientForTests(signedOut);
    assert.deepEqual(await characters.list({ scope: "mine" }), []);
    assert.equal(signedOut.calls.length, 0);

    const fake = makeFakeClient({
      handler: () => ({
        data: [
          { id: C1, name: "Aria", tagline: "Pilot" },
          { id: U1, name: "Bram", tagline: "Baker" },
        ],
        error: null,
      }),
    });
    setClientForTests(fake);
    const res = await characters.list({ query: "aria" });
    assert.equal(res.length, 1);
    assert.equal(res[0].name, "Aria");
  });

  it("messages.list reverses limited descending query and removeFrom uses gte on seq", async () => {
    const fake = makeFakeClient({
      handler: (rec) => {
        if (rec.ops.some((o) => o[0] === "eq" && o[1] === "id" && o[2] === M1)) {
          return { data: { seq: 5 }, error: null };
        }
        if (rec.ops.some((o) => o[0] === "delete")) {
          return { data: [{ id: M1 }], error: null };
        }
        return { data: [{ id: "b", seq: 4 }, { id: "a", seq: 3 }], error: null };
      },
    });
    setClientForTests(fake);

    const msgs = await messages.list(C1, { limit: 2, before: M1 });
    assert.deepEqual(msgs.map((m) => m.id), ["a", "b"]);
    assert.ok(fake.calls[1].ops.some((o) => o[0] === "lt" && o[1] === "seq" && o[2] === 5));

    const removed = await messages.removeFrom(C1, M1);
    assert.equal(removed, 1);
    assert.ok(fake.calls[3].ops.some((o) => o[0] === "gte" && o[1] === "seq" && o[2] === 5));
  });

  it("auth validates before request, maps guest/user, sets needsConfirmation, and unsubscribes", async () => {
    const fake = makeFakeClient({ session: null });
    setClientForTests(fake);

    await assert.rejects(() => auth.signIn("bad-email", "123456"), ValidationError);
    assert.equal(fake.calls.length, 0);

    assert.deepEqual(await auth.getUser(), { id: null, email: "", display_name: "Guest", guest: true });

    const signed = await auth.signUp("a@b.com", "123456");
    assert.equal(signed.needsConfirmation, true);

    const seen = [];
    const unsub = await auth.onAuthChange((u) => seen.push(u.display_name));
    fake.auth._emit("SIGNED_IN", { user: { id: U1, email: "sam@x.com", user_metadata: { display_name: "Sam" } } });
    unsub();
    fake.auth._emit("SIGNED_OUT", null);
    assert.deepEqual(seen, ["Sam"]);
  });

  it("real P0 getDb loader composes all 5 required supabase domains", async () => {
    setClientForTests(makeFakeClient());
    const db = await getDb({ provider: "supabase" });
    for (const domain of ["auth", "characters", "chats", "messages", "memories"]) {
      assert.equal(typeof db[domain], "object");
    }
    assert.equal((await db.auth.getUser()).id, U1);
  });

  it("getClient deduplicates concurrent creation calls so createClient runs once", async () => {
    let calls = 0;
    const fake = { auth: {} };
    const cfg = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_ANON_KEY: "anon-key" };
    const createClient = () => {
      calls++;
      return fake;
    };
    const [a, b] = await Promise.all([
      getClient({ config: cfg, createClient }),
      getClient({ config: cfg, createClient }),
    ]);
    assert.equal(calls, 1);
    assert.equal(a, fake);
    assert.equal(b, fake);
  });
});
