# Role: Unit and integration tests for gateway limits, GPU lock, auth verifier, and FastAPI routes.
# Inputs: unittest, FastAPI TestClient, httpx.MockTransport, and gateway modules.
# Output: Pass/fail assertions for validation, rate limits, streaming, filters, CORS, and plugins.
# Threats: Leaked locks/slots on error, unclosed upstream streams, wildcard CORS regressions.
# Stack: asyncio, json, pathlib, sys, tempfile, unittest, fastapi.testclient, httpx, app, auth, gpulock, limits
from __future__ import annotations

import asyncio
import json
from pathlib import Path
import sys
import tempfile
import unittest

GATEWAY_DIR = Path(__file__).resolve().parents[1]
if str(GATEWAY_DIR) not in sys.path:
    sys.path.insert(0, str(GATEWAY_DIR))

from fastapi.testclient import TestClient
import httpx

from app import ConfigError, Settings, create_app
from auth import SupabaseVerifier, bearer_from_header
from gpulock import GpuBusy, GpuLock
from limits import Blocked, GatewayError, RateLimiter, UserSlots, validate_chat_request

VALID_TOKEN = "a" * 30


class FakeVerifier:
    def __init__(self, uid: str = "user-12345678") -> None:
        self.uid = uid

    async def verify(self, token: str | None) -> str:
        if token != VALID_TOKEN:
            raise GatewayError("unauthorized", "Invalid token", 401)
        return self.uid


def test_settings(plugins_dir: Path | None = None) -> Settings:
    return Settings(
        supabase_url="https://example.supabase.co",
        supabase_anon_key="anon-key",
        allowed_origins=("http://localhost:8000",),
        model_alias="base",
        llama_url="http://127.0.0.1:8081",
        streaming_ok=True,
        rate_per_min=60,
        user_concurrency=1,
        ip_rate_per_min=100,
        auth_fail_per_min=10,
    )


class GatewayTests(unittest.TestCase):
    def test_settings_validation(self) -> None:
        with self.assertRaises(ConfigError):
            Settings.from_env({"SUPABASE_URL": "http://bad", "SUPABASE_ANON_KEY": "k"})
        with self.assertRaises(ConfigError):
            Settings.from_env({"SUPABASE_URL": "https://x.supabase.co", "SUPABASE_ANON_KEY": "k", "ALLOWED_ORIGINS": "*"})

    def test_validate_chat_request(self) -> None:
        res = validate_chat_request({"model": "base", "messages": [{"role": "user", "content": "hi"}], "extra": 1}, "base")
        self.assertEqual(res["model"], "base")
        self.assertNotIn("extra", res)
        with self.assertRaises(GatewayError) as ctx:
            validate_chat_request({"model": "other", "messages": [{"role": "user", "content": "hi"}]}, "base")
        self.assertEqual(ctx.exception.code, "model_not_loaded")
        with self.assertRaises(GatewayError):
            validate_chat_request({"model": "base", "messages": [{"role": "user", "content": "hi"}], "temperature": True}, "base")
        with self.assertRaises(GatewayError):
            validate_chat_request({"model": "base", "messages": [{"role": "user", "content": "hi"}], "max_tokens": 2000}, "base")

    def test_rate_limiter_and_user_slots(self) -> None:
        now = 0.0
        rl = RateLimiter(rate_per_min=60, burst=2, clock=lambda: now, max_keys=3)
        self.assertEqual(rl.check("u1")[0], True)
        self.assertEqual(rl.check("u1")[0], True)
        ok, retry = rl.check("u1")
        self.assertFalse(ok)
        self.assertGreaterEqual(retry, 1)
        now += 1.5
        self.assertTrue(rl.check("u1")[0])
        rl.check("u2")
        rl.check("u3")
        rl.check("u4")
        self.assertLessEqual(len(rl._buckets), 3)

        slots = UserSlots(1)
        self.assertTrue(slots.try_acquire("u1"))
        self.assertFalse(slots.try_acquire("u1"))
        slots.release("u1")
        slots.release("unknown")
        self.assertTrue(slots.try_acquire("u1"))

    def test_gpulock_priority_fifo_cap_timeout_cancel(self) -> None:
        async def run() -> None:
            lock = GpuLock(max_queue=2, wait_timeout_s=0.1)
            order: list[str] = []

            async def worker(name: str, prio: int, delay: float = 0.0) -> None:
                if delay:
                    await asyncio.sleep(delay)
                async with lock.acquire(name, prio):
                    order.append(name)
                    await asyncio.sleep(0.02)

            t1 = asyncio.create_task(worker("first", 0))
            await asyncio.sleep(0.005)
            t2 = asyncio.create_task(worker("low_prio", 5))
            t3 = asyncio.create_task(worker("high_prio", 1))
            await asyncio.gather(t1, t2, t3)
            self.assertEqual(order, ["first", "high_prio", "low_prio"])

            async with lock.acquire("hold", 0):
                w1 = asyncio.create_task(lock.acquire("q1", 0).__aenter__())
                w2 = asyncio.create_task(lock.acquire("q2", 0).__aenter__())
                await asyncio.sleep(0.005)
                with self.assertRaises(GpuBusy):
                    async with lock.acquire("q3", 0):
                        pass
                w1.cancel()
                w2.cancel()
                await asyncio.gather(w1, w2, return_exceptions=True)

            slow_lock = GpuLock(max_queue=2, wait_timeout_s=0.02)
            async with slow_lock.acquire("hold", 0):
                with self.assertRaises(GpuBusy):
                    async with slow_lock.acquire("waiter", 0):
                        pass

        asyncio.run(run())

    def test_supabase_verifier_cache_and_errors(self) -> None:
        calls = 0
        next_status = 200

        async def handler(request: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            if next_status == 200:
                return httpx.Response(200, json={"id": "u-1"})
            return httpx.Response(next_status, json={"error": "bad"})

        async def run() -> None:
            nonlocal next_status
            now = 0.0
            async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
                v = SupabaseVerifier("https://x.supabase.co", "anon", client, ttl_s=60, clock=lambda: now)
                with self.assertRaises(GatewayError):
                    await v.verify("short")
                self.assertEqual(calls, 0)
                self.assertEqual(await v.verify(VALID_TOKEN), "u-1")
                self.assertEqual(await v.verify(VALID_TOKEN), "u-1")
                self.assertEqual(calls, 1)

                now += 61
                next_status = 401
                with self.assertRaises(GatewayError) as ctx401:
                    await v.verify(VALID_TOKEN)
                self.assertEqual(ctx401.exception.code, "unauthorized")
                with self.assertRaises(GatewayError):
                    await v.verify(VALID_TOKEN)
                self.assertEqual(calls, 2)

                now += 11
                next_status = 500
                with self.assertRaises(GatewayError) as ctx500:
                    await v.verify(VALID_TOKEN)
                self.assertEqual(ctx500.exception.code, "auth_unavailable")

        asyncio.run(run())
        self.assertIsNone(bearer_from_header("Basic abc"))
        self.assertEqual(bearer_from_header("bearer tok"), "tok")

    def test_routes_streaming_filters_cors_and_bad_plugin(self) -> None:
        upstream_closed = False

        class TrackedStream(httpx.AsyncByteStream):
            async def __aiter__(self):
                yield b'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n'
                yield b"data: [DONE]\n\n"

            async def aclose(self) -> None:
                nonlocal upstream_closed
                upstream_closed = True

        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/health":
                return httpx.Response(200, json={"status": "ok"})
            body = json.loads(request.content.decode())
            if not body.get("stream", True):
                return httpx.Response(200, json={"choices": [{"message": {"content": "sync reply"}}]})
            return httpx.Response(200, stream=TrackedStream())

        http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        app = create_app(test_settings(), http=http, verifier=FakeVerifier())

        with TestClient(app) as client:
            h = client.get("/health").json()
            self.assertTrue(h["ok"])
            self.assertTrue(h["capabilities"]["text"])

            self.assertEqual(client.post("/v1/chat/completions", json={}).status_code, 401)

            r_sync = client.post(
                "/v1/chat/completions",
                headers={"Authorization": f"Bearer {VALID_TOKEN}"},
                json={"model": "base", "messages": [{"role": "user", "content": "hi"}], "stream": False},
            )
            self.assertEqual(r_sync.status_code, 200)
            self.assertEqual(r_sync.json()["choices"][0]["message"]["content"], "sync reply")

            r_stream = client.post(
                "/v1/chat/completions",
                headers={"Authorization": f"Bearer {VALID_TOKEN}"},
                json={"model": "base", "messages": [{"role": "user", "content": "hi"}], "stream": True},
            )
            self.assertEqual(r_stream.status_code, 200)
            self.assertIn("hello", r_stream.text)
            self.assertTrue(upstream_closed)

            cors_ok = client.options(
                "/v1/chat/completions",
                headers={"Origin": "http://localhost:8000", "Access-Control-Request-Method": "POST"},
            )
            self.assertEqual(cors_ok.headers.get("access-control-allow-origin"), "http://localhost:8000")
            cors_bad = client.options(
                "/v1/chat/completions",
                headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "POST"},
            )
            self.assertNotIn("access-control-allow-origin", cors_bad.headers)

        with tempfile.TemporaryDirectory() as tmp:
            pdir = Path(tmp)
            (pdir / "broken.py").write_text("raise RuntimeError('bad plugin')\n", encoding="utf-8")
            app2 = create_app(test_settings(), http=httpx.AsyncClient(transport=httpx.MockTransport(handler)), verifier=FakeVerifier(), plugins_dir=pdir)
            self.assertEqual(len(app2.state.ctx.plugin_errors), 1)
            self.assertEqual(app2.state.ctx.plugin_errors[0]["plugin"], "broken.py")

        down_http = httpx.AsyncClient(transport=httpx.MockTransport(lambda _r: (_ for _ in ()).throw(httpx.ConnectError("down"))))
        app_down = create_app(test_settings(), http=down_http, verifier=FakeVerifier())
        with TestClient(app_down) as client:
            r_down = client.post(
                "/v1/chat/completions",
                headers={"Authorization": f"Bearer {VALID_TOKEN}"},
                json={"model": "base", "messages": [{"role": "user", "content": "hi"}], "stream": False},
            )
            self.assertEqual(r_down.status_code, 503)
            self.assertEqual(r_down.json()["error"]["code"], "engine_down")

        app_flt = create_app(test_settings(), http=httpx.AsyncClient(transport=httpx.MockTransport(handler)), verifier=FakeVerifier())
        class RewriteFilter:
            def feed(self, text: str) -> str:
                return text.upper()
            def flush(self) -> str:
                return ""
        app_flt.state.ctx.add_output_filter(lambda _uid: RewriteFilter())
        with TestClient(app_flt) as client:
            r_flt = client.post(
                "/v1/chat/completions",
                headers={"Authorization": f"Bearer {VALID_TOKEN}"},
                json={"model": "base", "messages": [{"role": "user", "content": "hi"}], "stream": True},
            )
            self.assertIn("HELLO", r_flt.text)

        app_blk = create_app(test_settings(), http=httpx.AsyncClient(transport=httpx.MockTransport(handler)), verifier=FakeVerifier())
        class BlockFilter:
            def feed(self, text: str) -> str:
                raise Blocked("unsafe")
            def flush(self) -> str:
                return ""
        app_blk.state.ctx.add_output_filter(lambda _uid: BlockFilter())
        with TestClient(app_blk) as client:
            r_blk = client.post(
                "/v1/chat/completions",
                headers={"Authorization": f"Bearer {VALID_TOKEN}"},
                json={"model": "base", "messages": [{"role": "user", "content": "hi"}], "stream": True},
            )
            self.assertIn('"code":"blocked"', r_blk.text)

        app_in_blk = create_app(test_settings(), http=httpx.AsyncClient(transport=httpx.MockTransport(handler)), verifier=FakeVerifier())
        app_in_blk.state.ctx.add_input_filter(lambda _u, _m: (_ for _ in ()).throw(Blocked("nope")))
        with TestClient(app_in_blk) as client:
            r_in = client.post(
                "/v1/chat/completions",
                headers={"Authorization": f"Bearer {VALID_TOKEN}"},
                json={"model": "base", "messages": [{"role": "user", "content": "hi"}], "stream": False},
            )
            self.assertEqual(r_in.status_code, 400)
            self.assertEqual(r_in.json()["error"]["code"], "blocked")


if __name__ == "__main__":
    unittest.main()
