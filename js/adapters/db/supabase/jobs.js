// Role: Supabase jobs domain adapter with RLS-safe CRUD and Realtime + polling fallback.
// Inputs: Job kind/payload, job UUIDs, list filters, subscribe callbacks, and Supabase client.
// Output: Job records, cancel transitions, and unsubscribe functions; AppError subclasses on failure.
// Threats: Cross-user access, oversized payloads, Realtime channel drops, leaked polling intervals.
// Stack: ../../../errors.js, ./client.js

import { DbError, ValidationError } from "../../../errors.js";
import { getClient, isUuid, requireUser, toAppError } from "./client.js";

const VALID_KINDS = new Set(["tts", "image"]);
const VALID_STATUSES = new Set(["queued", "running", "done", "failed", "canceled"]);
const MAX_PAYLOAD_BYTES = 32768;
const DEFAULT_POLL_INTERVAL_MS = 3000;

let pollIntervalMs = DEFAULT_POLL_INTERVAL_MS;

export function setPollIntervalForTests(ms) {
  pollIntervalMs = Math.max(10, Number(ms) || DEFAULT_POLL_INTERVAL_MS);
}

function validateCreateInput({ kind, payload } = {}) {
  if (!VALID_KINDS.has(kind)) {
    throw new ValidationError(`Job kind must be "tts" or "image", got "${String(kind)}"`);
  }
  const normalizedPayload = payload === undefined ? {} : payload;
  if (
    !normalizedPayload ||
    typeof normalizedPayload !== "object" ||
    Array.isArray(normalizedPayload)
  ) {
    throw new ValidationError("Job payload must be a plain JSON object");
  }
  const encoded = new TextEncoder().encode(JSON.stringify(normalizedPayload));
  if (encoded.byteLength > MAX_PAYLOAD_BYTES) {
    throw new ValidationError(`Job payload exceeds ${MAX_PAYLOAD_BYTES} bytes`);
  }
  return { kind, payload: normalizedPayload };
}

async function fetchJobById(id) {
  if (!isUuid(id)) {
    throw new DbError(`Job "${String(id)}" not found`, { code: "not_found" });
  }
  const client = await getClient();
  const { data, error } = await client.from("jobs").select("*").eq("id", id).maybeSingle();
  if (error) throw toAppError(error, "Failed to get job");
  if (!data) {
    throw new DbError(`Job "${id}" not found`, { code: "not_found" });
  }
  return data;
}

export default {
  async create(input) {
    const { kind, payload } = validateCreateInput(input);
    await requireUser();
    const client = await getClient();
    const { data, error } = await client
      .from("jobs")
      .insert({ kind, payload })
      .select()
      .single();
    if (error) throw toAppError(error, "Failed to create job");
    return data;
  },

  async get(id) {
    return fetchJobById(id);
  },

  async list({ limit = 50, status } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new ValidationError("list limit must be an integer between 1 and 200");
    }
    if (status !== undefined && status !== null && !VALID_STATUSES.has(status)) {
      throw new ValidationError(`Invalid job status filter: "${String(status)}"`);
    }
    const client = await getClient();
    let query = client.from("jobs").select("*");
    if (status) {
      query = query.eq("status", status);
    }
    query = query.order("created_at", { ascending: false }).limit(limit);
    const { data, error } = await query;
    if (error) throw toAppError(error, "Failed to list jobs");
    return Array.isArray(data) ? data : [];
  },

  async cancel(id) {
    if (!isUuid(id)) {
      throw new DbError(`Job "${String(id)}" not found`, { code: "not_found" });
    }
    await requireUser();
    const client = await getClient();
    const { data, error } = await client
      .from("jobs")
      .update({ status: "canceled" })
      .eq("id", id)
      .eq("status", "queued")
      .select()
      .maybeSingle();
    if (error) throw toAppError(error, "Failed to cancel job");
    if (!data) {
      const existing = await fetchJobById(id);
      throw new ValidationError(`Cannot cancel job in "${existing.status}" state`, {
        code: "invalid_state",
      });
    }
    return data;
  },

  subscribe(id, cb, { onError } = {}) {
    if (typeof cb !== "function") {
      throw new ValidationError("subscribe requires a callback function");
    }
    if (!isUuid(id)) {
      throw new DbError(`Job "${String(id)}" not found`, { code: "not_found" });
    }

    let stopped = false;
    let pollTimer = null;
    let clientRef = null;
    let channelRef = null;

    function startPolling() {
      if (stopped || pollTimer !== null) return;
      pollTimer = setInterval(async () => {
        if (stopped) return;
        try {
          const row = await fetchJobById(id);
          if (!stopped) cb(row);
        } catch (err) {
          const mapped = toAppError(err, "Failed to poll job");
          if (typeof onError === "function") {
            onError(mapped);
          } else {
            console.warn("Job polling error:", mapped);
          }
        }
      }, pollIntervalMs);
    }

    (async () => {
      try {
        const client = await getClient();
        if (stopped) return;
        clientRef = client;

        if (typeof client.channel !== "function") {
          startPolling();
          return;
        }

        const channel = client
          .channel(`jobs:${id}:${Math.random().toString(36).slice(2, 8)}`)
          .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "jobs", filter: `id=eq.${id}` },
            (payload) => {
              if (!stopped && payload?.new) {
                cb(payload.new);
              }
            },
          );
        channelRef = channel;

        channel.subscribe((status, err) => {
          if (stopped) return;
          if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED" || err) {
            startPolling();
          }
        });
      } catch (err) {
        if (stopped) return;
        const mapped = toAppError(err, "Failed to subscribe to job");
        if (typeof onError === "function") onError(mapped);
        startPolling();
      }
    })();

    return () => {
      stopped = true;
      if (pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (channelRef) {
        if (typeof clientRef?.removeChannel === "function") {
          clientRef.removeChannel(channelRef);
        } else if (typeof channelRef.unsubscribe === "function") {
          channelRef.unsubscribe();
        }
        channelRef = null;
      }
    };
  },
};
