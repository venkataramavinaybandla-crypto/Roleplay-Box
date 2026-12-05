// Role: Local in-memory jobs domain adapter with simulated async worker and row subscriptions.
// Inputs: Job kind/payload, job IDs, list filters, and subscribe callbacks.
// Output: Job records, cancel transitions, and unsubscribe functions; DbError/ValidationError on failure.
// Threats: Cross-user job access, oversized payloads, stale timers after cancel or store reset.
// Stack: ../../../errors.js, ./store.js

import { DbError, ValidationError } from "../../../errors.js";
import { createStore, currentUser, newId, nowIso } from "./store.js";

const VALID_KINDS = new Set(["tts", "image"]);
const VALID_STATUSES = new Set(["queued", "running", "done", "failed", "canceled"]);
const MAX_PAYLOAD_BYTES = 32768;
const SILENT_WAV_DATA_URL =
  "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const jobsStore = createStore("jobs", []);
const listeners = new Map();
const activeTimers = new Map();
let stepDelayMs = 25;

export function setMockWorkerDelayForTests(ms) {
  stepDelayMs = Math.max(0, Number(ms) || 0);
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
  return { kind, payload: JSON.parse(JSON.stringify(normalizedPayload)) };
}

function buildFakeResult(job) {
  if (job.kind === "tts") {
    return {
      audio_url: SILENT_WAV_DATA_URL,
      duration_ms: 500,
      voice: typeof job.payload?.voice === "string" ? job.payload.voice : "default",
    };
  }
  return {
    image_url: TINY_PNG_DATA_URL,
    width: 512,
    height: 512,
  };
}

function notifyJob(job) {
  const subs = listeners.get(job.id);
  if (!subs || subs.size === 0) return;
  for (const cb of [...subs]) {
    cb({ ...job });
  }
}

function clearJobTimer(id) {
  const timer = activeTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    activeTimers.delete(id);
  }
}

function scheduleMockWorker(jobId) {
  clearJobTimer(jobId);
  const t1 = setTimeout(() => {
    activeTimers.delete(jobId);
    const jobs = jobsStore.read();
    const idx = jobs.findIndex((j) => j.id === jobId);
    if (idx === -1 || jobs[idx].status !== "queued") return;

    const runningJob = {
      ...jobs[idx],
      status: "running",
      started_at: nowIso(),
      attempts: (jobs[idx].attempts || 0) + 1,
    };
    jobs[idx] = runningJob;
    jobsStore.write(jobs);
    notifyJob(runningJob);

    const t2 = setTimeout(() => {
      activeTimers.delete(jobId);
      const latestJobs = jobsStore.read();
      const latestIdx = latestJobs.findIndex((j) => j.id === jobId);
      if (latestIdx === -1 || latestJobs[latestIdx].status !== "running") return;

      const doneJob = {
        ...latestJobs[latestIdx],
        status: "done",
        finished_at: nowIso(),
        result: buildFakeResult(latestJobs[latestIdx]),
      };
      latestJobs[latestIdx] = doneJob;
      jobsStore.write(latestJobs);
      notifyJob(doneJob);
    }, stepDelayMs);
    activeTimers.set(jobId, t2);
  }, stepDelayMs);
  activeTimers.set(jobId, t1);
}

function findUserJobIndex(jobs, id, userId) {
  const idx = jobs.findIndex((j) => j.id === id && j.user_id === userId);
  if (idx === -1) {
    throw new DbError(`Job "${String(id)}" not found`, { code: "not_found" });
  }
  return idx;
}

export default {
  async create(input) {
    const { kind, payload } = validateCreateInput(input);
    const job = {
      id: newId(),
      user_id: currentUser().id,
      kind,
      status: "queued",
      payload,
      result: null,
      error: null,
      attempts: 0,
      created_at: nowIso(),
      started_at: null,
      finished_at: null,
    };
    const jobs = jobsStore.read();
    jobs.push(job);
    jobsStore.write(jobs);
    scheduleMockWorker(job.id);
    return { ...job };
  },

  async get(id) {
    const jobs = jobsStore.read();
    const idx = findUserJobIndex(jobs, id, currentUser().id);
    return { ...jobs[idx] };
  },

  async list({ limit = 50, status } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new ValidationError("list limit must be an integer between 1 and 200");
    }
    if (status !== undefined && status !== null && !VALID_STATUSES.has(status)) {
      throw new ValidationError(`Invalid job status filter: "${String(status)}"`);
    }
    const userId = currentUser().id;
    return jobsStore
      .read()
      .filter((j) => j.user_id === userId && (!status || j.status === status))
      .sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""))
      .slice(0, limit)
      .map((j) => ({ ...j }));
  },

  async cancel(id) {
    const jobs = jobsStore.read();
    const idx = findUserJobIndex(jobs, id, currentUser().id);
    if (jobs[idx].status !== "queued") {
      throw new ValidationError(`Cannot cancel job in "${jobs[idx].status}" state`, {
        code: "invalid_state",
      });
    }
    clearJobTimer(id);
    const canceled = {
      ...jobs[idx],
      status: "canceled",
      finished_at: nowIso(),
    };
    jobs[idx] = canceled;
    jobsStore.write(jobs);
    notifyJob(canceled);
    return { ...canceled };
  },

  subscribe(id, cb) {
    if (typeof cb !== "function") {
      throw new ValidationError("subscribe requires a callback function");
    }
    let subs = listeners.get(id);
    if (!subs) {
      subs = new Set();
      listeners.set(id, subs);
    }
    subs.add(cb);
    return () => {
      const current = listeners.get(id);
      if (!current) return;
      current.delete(cb);
      if (current.size === 0) {
        listeners.delete(id);
      }
    };
  },
};
