# Role: Unit tests for gateway/plugins/jobs_worker.py covering claim, retry, cancel, stale reset, and validation.
# Inputs: unittest, FastAPI TestClient, GatewayContext, FakeJobStore, and jobs_worker plugin.
# Output: Pass/fail assertions for worker lifecycle, GPU lock priority, error redaction, and capabilities.
# Threats: Secret leakage in errors, runaway retries, double-claims, unhandled plugin crashes.
# Stack: asyncio, os, pathlib, sys, tempfile, unittest, fastapi.testclient, httpx, app, plugins.jobs_worker
from __future__ import annotations

import asyncio
import os
from pathlib import Path
import sys
import tempfile
import unittest

GATEWAY_DIR = Path(__file__).resolve().parents[1]
if str(GATEWAY_DIR) not in sys.path:
    sys.path.insert(0, str(GATEWAY_DIR))

from fastapi.testclient import TestClient
import httpx

from app import GatewayContext, Settings, create_app
from plugins import jobs_worker


class FakeJobStore:
    def __init__(self, initial_jobs: list[dict] | None = None) -> None:
        self.jobs: dict[str, dict] = {j["id"]: dict(j) for j in (initial_jobs or [])}
        self.stale_resets: list[int] = []
        self.claim_calls: list[list[str]] = []

    async def reset_stale_running(self, older_than_seconds: int = 600) -> int:
        self.stale_resets.append(older_than_seconds)
        count = 0
        for job in self.jobs.values():
            if job.get("status") == "running" and job.get("stale"):
                job["status"] = "queued"
                job["started_at"] = None
                count += 1
        return count

    async def claim_job(self, kinds: list[str]) -> dict | None:
        self.claim_calls.append(list(kinds))
        for job in self.jobs.values():
            if job.get("status") == "queued" and job.get("kind") in kinds:
                job["status"] = "running"
                job["attempts"] = int(job.get("attempts") or 0) + 1
                return dict(job)
        return None

    async def get_job(self, job_id: str) -> dict | None:
        job = self.jobs.get(job_id)
        return dict(job) if job is not None else None

    async def mark_done(self, job_id: str, result: dict) -> None:
        self.jobs[job_id]["status"] = "done"
        self.jobs[job_id]["result"] = result
        self.jobs[job_id]["error"] = None

    async def requeue_for_retry(self, job_id: str, error_msg: str) -> None:
        self.jobs[job_id]["status"] = "queued"
        self.jobs[job_id]["started_at"] = None
        self.jobs[job_id]["error"] = error_msg

    async def mark_failed(self, job_id: str, error_msg: str) -> None:
        self.jobs[job_id]["status"] = "failed"
        self.jobs[job_id]["error"] = error_msg


def make_ctx() -> GatewayContext:
    settings = Settings(
        supabase_url="https://example.supabase.co",
        supabase_anon_key="anon-key",
        allowed_origins=("http://localhost:8000",),
    )
    http = httpx.AsyncClient(transport=httpx.MockTransport(lambda req: httpx.Response(200, json={"ok": True})))
    return GatewayContext(settings, http, verifier=None)


class JobsWorkerTests(unittest.TestCase):
    def test_idle_when_no_handlers_registered(self) -> None:
        async def run() -> None:
            ctx = make_ctx()
            try:
                store = FakeJobStore([{"id": "j1", "kind": "tts", "status": "queued", "payload": {}}])
                worker = jobs_worker.JobsWorker(ctx, store)
                self.assertEqual(await worker.run_once(), "idle")
                self.assertEqual(store.claim_calls, [])
            finally:
                await ctx.http.aclose()

        asyncio.run(run())

    def test_claim_and_execute_handler_under_gpu_lock(self) -> None:
        async def run() -> None:
            ctx = make_ctx()
            try:
                store = FakeJobStore([
                    {"id": "j-img", "kind": "image", "status": "queued", "payload": {"prompt": "sky"}},
                    {"id": "j-tts", "kind": "tts", "status": "queued", "payload": {"text": "hello"}},
                ])
                seen_holder: list[str | None] = []

                async def handle_tts(job: dict) -> dict:
                    seen_holder.append(ctx.gpu.status()["holder"])
                    return {"audio_url": "https://example.com/a.wav"}

                ctx.register_job_handler("tts", handle_tts)
                worker = jobs_worker.JobsWorker(ctx, store)

                outcome = await worker.run_once()
                self.assertEqual(outcome, "done")
                self.assertEqual(store.claim_calls, [["tts"]])
                self.assertEqual(seen_holder, ["tts"])
                self.assertEqual(store.jobs["j-tts"]["status"], "done")
                self.assertEqual(store.jobs["j-img"]["status"], "queued")
                self.assertFalse(ctx.gpu.status()["busy"])
            finally:
                await ctx.http.aclose()

        asyncio.run(run())

    def test_retry_once_then_fail_and_redact_secret(self) -> None:
        async def run() -> None:
            ctx = make_ctx()
            try:
                secret = "super-secret-service-key"
                store = FakeJobStore([{"id": "j1", "kind": "tts", "status": "queued", "payload": {}}])

                async def failing_handler(_job: dict) -> dict:
                    raise RuntimeError(f"upstream failed with key={secret}")

                ctx.register_job_handler("tts", failing_handler)
                worker = jobs_worker.JobsWorker(ctx, store, secret_to_redact=secret)

                self.assertEqual(await worker.run_once(), "requeued")
                self.assertEqual(store.jobs["j1"]["status"], "queued")
                self.assertEqual(store.jobs["j1"]["attempts"], 1)
                self.assertNotIn(secret, store.jobs["j1"]["error"])

                self.assertEqual(await worker.run_once(), "failed")
                self.assertEqual(store.jobs["j1"]["status"], "failed")
                self.assertEqual(store.jobs["j1"]["attempts"], 2)
                self.assertNotIn(secret, store.jobs["j1"]["error"])
            finally:
                await ctx.http.aclose()

        asyncio.run(run())

    def test_cancel_before_run_and_invalid_kind_or_oversize_payload(self) -> None:
        async def run() -> None:
            ctx = make_ctx()
            try:
                called = False

                async def handle_tts(_job: dict) -> dict:
                    nonlocal called
                    called = True
                    return {"ok": True}

                ctx.register_job_handler("tts", handle_tts)
                store = FakeJobStore([
                    {"id": "j-cancel", "kind": "tts", "status": "canceled", "payload": {}},
                    {"id": "j-unknown", "kind": "video", "status": "running", "attempts": 1, "payload": {}},
                    {"id": "j-big", "kind": "tts", "status": "running", "attempts": 1, "payload": {"t": "x" * 33000}},
                ])
                worker = jobs_worker.JobsWorker(ctx, store)

                self.assertEqual(
                    await worker.process_job({"id": "j-cancel", "kind": "tts", "attempts": 1, "payload": {}}),
                    "skipped",
                )
                self.assertFalse(called)

                self.assertEqual(await worker.process_job(store.jobs["j-unknown"]), "failed")
                self.assertEqual(store.jobs["j-unknown"]["status"], "failed")

                self.assertEqual(await worker.process_job(store.jobs["j-big"]), "failed")
                self.assertEqual(store.jobs["j-big"]["status"], "failed")
            finally:
                await ctx.http.aclose()

        asyncio.run(run())

    def test_startup_resets_stale_running_and_health_reports_capabilities(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            pdir = Path(tmp)
            (pdir / "jobs_worker.py").write_text(
                (GATEWAY_DIR / "plugins" / "jobs_worker.py").read_text(encoding="utf-8"),
                encoding="utf-8",
            )
            (pdir / "tts_stub.py").write_text(
                "def register(app, ctx):\n"
                "    async def h(job):\n"
                "        return {'ok': True}\n"
                "    ctx.register_job_handler('tts', h)\n"
                "    return {'tts': True}\n",
                encoding="utf-8",
            )

            settings = Settings(
                supabase_url="https://example.supabase.co",
                supabase_anon_key="anon-key",
                allowed_origins=("http://localhost:8000",),
            )
            http = httpx.AsyncClient(transport=httpx.MockTransport(lambda req: httpx.Response(200, json={"ok": True})))
            prev_key = os.environ.pop("SUPABASE_SERVICE_KEY", None)
            try:
                app = create_app(settings, http=http, plugins_dir=pdir)
                with TestClient(app) as client:
                    res = client.get("/health")
                    self.assertEqual(res.status_code, 200)
                    caps = res.json()["capabilities"]
                    self.assertTrue(caps["jobs"])
                    self.assertEqual(caps["job_kinds"], ["tts"])
            finally:
                if prev_key is not None:
                    os.environ["SUPABASE_SERVICE_KEY"] = prev_key
                asyncio.run(http.aclose())

        async def run_stale() -> None:
            ctx = make_ctx()
            try:
                store = FakeJobStore([
                    {"id": "j-stale", "kind": "tts", "status": "running", "stale": True, "payload": {}},
                ])
                worker = jobs_worker.JobsWorker(ctx, store)
                await worker.startup()
                await worker.shutdown()
                self.assertEqual(store.stale_resets, [600])
                self.assertEqual(store.jobs["j-stale"]["status"], "queued")
            finally:
                await ctx.http.aclose()

        asyncio.run(run_stale())


if __name__ == "__main__":
    unittest.main()
