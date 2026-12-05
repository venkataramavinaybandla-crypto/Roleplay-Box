# Role: Background async jobs worker plugin claiming and executing Supabase jobs under the GPU lock.
# Inputs: GatewayContext (http, gpu, job_handlers), env SUPABASE_SERVICE_KEY, Supabase PostgREST RPC.
# Output: Capabilities {"jobs": True, "job_kinds": [...]}, lifecycle hooks, and job result/error updates.
# Threats: Service key leakage in logs, worker double-claim, poisoned payload size, runaway retries, stale running rows.
# Stack: asyncio, contextlib, datetime, json, logging, os, typing, httpx
from __future__ import annotations

import asyncio
from contextlib import suppress
from datetime import datetime, timedelta, timezone
import json
import logging
import os
from typing import Any, Protocol

import httpx

logger = logging.getLogger("roleplay_box_gateway.jobs_worker")

ALLOWED_KINDS = frozenset({"tts", "image"})
MAX_PAYLOAD_BYTES = 32768
STALE_RUNNING_SECONDS = 600
POLL_INTERVAL_S = 1.0
JOB_GPU_PRIORITY = 10
MAX_ATTEMPTS = 2
MAX_ERROR_LEN = 200


class JobStore(Protocol):
    async def reset_stale_running(self, older_than_seconds: int = STALE_RUNNING_SECONDS) -> int: ...
    async def claim_job(self, kinds: list[str]) -> dict[str, Any] | None: ...
    async def get_job(self, job_id: str) -> dict[str, Any] | None: ...
    async def mark_done(self, job_id: str, result: dict[str, Any]) -> None: ...
    async def requeue_for_retry(self, job_id: str, error_msg: str) -> None: ...
    async def mark_failed(self, job_id: str, error_msg: str) -> None: ...


class NonRetryableJobError(ValueError):
    pass


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _safe_error(exc: Exception, secret: str = "") -> str:
    detail = f"{type(exc).__name__}: {exc}".replace("\r", " ").replace("\n", " ").strip()
    if secret:
        detail = detail.replace(secret, "[REDACTED]")
    if len(detail) > MAX_ERROR_LEN:
        detail = detail[: MAX_ERROR_LEN - 3] + "..."
    return detail or type(exc).__name__


class SupabaseJobStore:
    def __init__(self, supabase_url: str, service_key: str, http: httpx.AsyncClient) -> None:
        self._base = supabase_url.rstrip("/")
        self._service_key = service_key
        self._http = http

    def _headers(self, prefer: str | None = None) -> dict[str, str]:
        headers = {
            "apikey": self._service_key,
            "Authorization": f"Bearer {self._service_key}",
            "Content-Type": "application/json",
        }
        if prefer:
            headers["Prefer"] = prefer
        return headers

    async def reset_stale_running(self, older_than_seconds: int = STALE_RUNNING_SECONDS) -> int:
        cutoff = (datetime.now(timezone.utc) - timedelta(seconds=older_than_seconds)).isoformat()
        resp = await self._http.patch(
            f"{self._base}/rest/v1/jobs",
            params={"status": "eq.running", "started_at": f"lt.{cutoff}"},
            headers=self._headers("return=representation"),
            json={"status": "queued", "started_at": None},
            timeout=10.0,
        )
        resp.raise_for_status()
        rows = resp.json()
        return len(rows) if isinstance(rows, list) else 0

    async def claim_job(self, kinds: list[str]) -> dict[str, Any] | None:
        resp = await self._http.post(
            f"{self._base}/rest/v1/rpc/claim_job",
            headers=self._headers(),
            json={"kinds": kinds},
            timeout=10.0,
        )
        resp.raise_for_status()
        rows = resp.json()
        if isinstance(rows, list) and rows:
            return rows[0]
        return None

    async def get_job(self, job_id: str) -> dict[str, Any] | None:
        resp = await self._http.get(
            f"{self._base}/rest/v1/jobs",
            params={"id": f"eq.{job_id}", "select": "*"},
            headers=self._headers(),
            timeout=10.0,
        )
        resp.raise_for_status()
        rows = resp.json()
        if isinstance(rows, list) and rows:
            return rows[0]
        return None

    async def mark_done(self, job_id: str, result: dict[str, Any]) -> None:
        resp = await self._http.patch(
            f"{self._base}/rest/v1/jobs",
            params={"id": f"eq.{job_id}", "status": "eq.running"},
            headers=self._headers(),
            json={"status": "done", "result": result, "error": None, "finished_at": _now_iso()},
            timeout=10.0,
        )
        resp.raise_for_status()

    async def requeue_for_retry(self, job_id: str, error_msg: str) -> None:
        resp = await self._http.patch(
            f"{self._base}/rest/v1/jobs",
            params={"id": f"eq.{job_id}", "status": "eq.running"},
            headers=self._headers(),
            json={"status": "queued", "started_at": None, "error": error_msg[:MAX_ERROR_LEN]},
            timeout=10.0,
        )
        resp.raise_for_status()

    async def mark_failed(self, job_id: str, error_msg: str) -> None:
        resp = await self._http.patch(
            f"{self._base}/rest/v1/jobs",
            params={"id": f"eq.{job_id}", "status": "eq.running"},
            headers=self._headers(),
            json={
                "status": "failed",
                "error": error_msg[:MAX_ERROR_LEN],
                "finished_at": _now_iso(),
            },
            timeout=10.0,
        )
        resp.raise_for_status()


def validate_job(job: Any, registered_handlers: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    if not isinstance(job, dict):
        raise NonRetryableJobError("Invalid job record.")
    kind = job.get("kind")
    if not isinstance(kind, str) or kind not in ALLOWED_KINDS or kind not in registered_handlers:
        raise NonRetryableJobError("Unsupported job kind.")
    payload = job.get("payload")
    if not isinstance(payload, dict):
        raise NonRetryableJobError("Job payload must be an object.")
    encoded = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    if len(encoded) > MAX_PAYLOAD_BYTES:
        raise NonRetryableJobError("Job payload exceeds maximum size.")
    return kind, payload


class JobsWorker:
    def __init__(
        self,
        ctx: Any,
        store: JobStore | None,
        *,
        poll_interval_s: float = POLL_INTERVAL_S,
        secret_to_redact: str = "",
    ) -> None:
        self.ctx = ctx
        self.store = store
        self.poll_interval_s = poll_interval_s
        self._secret_to_redact = secret_to_redact
        self._task: asyncio.Task[None] | None = None

    def registered_kinds(self) -> list[str]:
        return sorted(k for k in self.ctx.job_handlers if k in ALLOWED_KINDS)

    async def process_job(self, job: dict[str, Any]) -> str:
        job_id = str(job.get("id") or "")
        attempts = int(job.get("attempts") or 1)
        try:
            kind, _payload = validate_job(job, self.ctx.job_handlers)
            handler = self.ctx.job_handlers[kind]

            if self.store is not None:
                fresh = await self.store.get_job(job_id)
                if fresh is None or fresh.get("status") != "running":
                    return "skipped"

            async with self.ctx.gpu.acquire(kind, priority=JOB_GPU_PRIORITY):
                result = await handler(job)
            if not isinstance(result, dict):
                raise NonRetryableJobError("Job handler must return a dict.")

            if self.store is not None:
                await self.store.mark_done(job_id, result)
            return "done"
        except NonRetryableJobError as exc:
            if self.store is not None and job_id:
                await self.store.mark_failed(job_id, _safe_error(exc, self._secret_to_redact))
            return "failed"
        except Exception as exc:
            msg = _safe_error(exc, self._secret_to_redact)
            if self.store is not None and job_id:
                if attempts < MAX_ATTEMPTS:
                    await self.store.requeue_for_retry(job_id, msg)
                    return "requeued"
                await self.store.mark_failed(job_id, msg)
            return "failed"

    async def run_once(self) -> str:
        if self.store is None:
            return "idle"
        kinds = self.registered_kinds()
        if not kinds:
            return "idle"
        job = await self.store.claim_job(kinds)
        if job is None:
            return "empty"
        return await self.process_job(job)

    async def startup(self) -> None:
        if self.store is not None:
            try:
                reset_count = await self.store.reset_stale_running(STALE_RUNNING_SECONDS)
                if reset_count:
                    logger.info("Reset %d stale running jobs to queued", reset_count)
            except Exception as exc:
                logger.warning("Failed to reset stale running jobs: %s", type(exc).__name__)
        self._task = asyncio.create_task(self.run_loop())

    async def shutdown(self) -> None:
        if self._task is not None:
            self._task.cancel()
            with suppress(asyncio.CancelledError):
                await self._task
            self._task = None

    async def run_loop(self) -> None:
        while True:
            try:
                outcome = await self.run_once()
                if outcome in ("idle", "empty"):
                    await asyncio.sleep(self.poll_interval_s)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("Jobs worker loop error: %s", type(exc).__name__)
                await asyncio.sleep(self.poll_interval_s)


def register(_app: Any, ctx: Any) -> dict[str, Any]:
    service_key = (os.environ.get("SUPABASE_SERVICE_KEY") or "").strip()
    store = getattr(ctx, "job_store", None)
    if store is None:
        if service_key:
            store = SupabaseJobStore(ctx.settings.supabase_url, service_key, ctx.http)
        else:
            logger.warning("SUPABASE_SERVICE_KEY not set; jobs worker idling")

    worker = JobsWorker(ctx, store, secret_to_redact=service_key)
    ctx.add_startup_hook(worker.startup)
    ctx.add_shutdown_hook(worker.shutdown)
    return {
        "jobs": True,
        "job_kinds": worker.registered_kinds(),
    }
