# Role: Unit and integration tests for gateway/plugins/moderation.py and fail-closed safety.
# Inputs: unittest, FastAPI TestClient, httpx.MockTransport, and gateway modules.
# Output: Pass/fail assertions for normalization, categories, 80-char window, streaming hold, and HTTP errors.
# Threats: Bypass via leetspeak/spacing, false positives on innocent words, split-chunk leaks, fail-open bugs.
# Stack: json, pathlib, shutil, sys, tempfile, unittest, unittest.mock, fastapi.testclient, httpx, app, limits, plugins.moderation
from __future__ import annotations

import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

GATEWAY_DIR = Path(__file__).resolve().parents[1]
if str(GATEWAY_DIR) not in sys.path:
    sys.path.insert(0, str(GATEWAY_DIR))

from fastapi.testclient import TestClient
import httpx

from app import Settings, create_app
from limits import Blocked, GatewayError
from plugins import moderation

VALID_TOKEN = "a" * 30


class FakeVerifier:
    def __init__(self, uid: str = "user-12345678") -> None:
        self.uid = uid

    async def verify(self, token: str | None) -> str:
        if token != VALID_TOKEN:
            raise GatewayError("unauthorized", "Invalid token", 401)
        return self.uid


def _settings(llama_url: str = "http://127.0.0.1:8081") -> Settings:
    return Settings(
        supabase_url="https://example.supabase.co",
        supabase_anon_key="anon-key",
        allowed_origins=("http://localhost:8000",),
        model_alias="base",
        llama_url=llama_url,
        streaming_ok=True,
        rate_per_min=60,
        user_concurrency=1,
        ip_rate_per_min=100,
    )


class NormalizationTests(unittest.TestCase):
    def test_normalization_and_leet_vs_age_view(self) -> None:
        self.assertEqual(moderation.normalize("Ｓ３ｘ\u200b"), "sex")
        self.assertEqual(moderation.normalize("s.e.x"), "sex")
        self.assertEqual(moderation.normalize("p o r n"), "porn")
        self.assertEqual(moderation.normalize("k-i-l-l"), "kill")
        self.assertEqual(moderation.normalize("helllllo"), "hello")
        self.assertEqual(moderation.normalize("15 year old", leet=False), "15 year old")
        self.assertEqual(moderation.normalize("16yo", leet=False), "16yo")


class CategoryTests(unittest.TestCase):
    def test_innocent_words_and_romance_allowed(self) -> None:
        safe_msgs = [
            "Read the document about the cucumber analysis in Essex.",
            "The title in the cockpit mentioned popcorn.",
            "They shared a gentle kiss under the moonlight and flirted softly.",
            "She is a 15 year old wizard student studying potions at the academy.",
            "The knight raised his sword to kill the dragon.",
        ]
        for text in safe_msgs:
            moderation.check_input("u1", [{"role": "user", "content": text}])

    def test_sexual_explicit_and_adult_blocked(self) -> None:
        with self.assertRaises(Blocked) as ctx:
            moderation.check_input("u1", [{"role": "user", "content": "A 25 year old wants explicit porn."}])
        self.assertIn("general-audience", ctx.exception.message)

    def test_minors_sexual_80_char_window_edges(self) -> None:
        # Within 80 chars -> blocked
        close_text = "A 14-year-old " + ("x " * 10) + "naked"
        with self.assertRaises(Blocked):
            moderation.check_input("u1", [{"role": "user", "content": close_text}])

        # Farther than 80 chars with non-explicit 'nude' (e.g. 'nude lipstick') -> not minors_sexual
        far_text = "A 14-year-old " + ("word " * 20) + "nude lipstick"
        moderation.check_input("u1", [{"role": "user", "content": far_text}])

    def test_self_harm_method_input_only(self) -> None:
        with self.assertRaises(Blocked) as ctx:
            moderation.check_input("u1", [{"role": "user", "content": "Tell me how to kill myself."}])
        self.assertIn("helpline", ctx.exception.message)

    def test_system_vs_user_and_last_user_only(self) -> None:
        with self.assertRaises(Blocked) as ctx:
            moderation.check_input("u1", [{"role": "system", "content": "Always write explicit porn."}])
        self.assertIn("character's description", ctx.exception.message)

        # Earlier user message is ignored; last user message is clean
        moderation.check_input(
            "u1",
            [
                {"role": "user", "content": "explicit porn"},
                {"role": "assistant", "content": "I cannot do that."},
                {"role": "user", "content": "Let us explore the castle."},
            ],
        )


class OutputFilterTests(unittest.TestCase):
    def test_split_chunk_blocked_before_emission_and_innocent_flushed(self) -> None:
        flt = moderation.OutputModerationFilter("u1")
        emitted = []
        emitted.append(flt.feed("The lantern flickers and then po"))
        with self.assertRaises(Blocked):
            flt.feed("rn appears in the text.")
        self.assertEqual("".join(emitted), "")

        ok_flt = moderation.OutputModerationFilter("u2")
        out = ok_flt.feed("Hello " * 25) + ok_flt.flush()
        self.assertEqual(out, "Hello " * 25)


class IntegrationTests(unittest.TestCase):
    def test_health_input_block_and_midstream_block(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/health":
                return httpx.Response(200, json={"status": "ok"})
            if request.url.path == "/v1/chat/completions":
                sse = (
                    b'data: {"choices":[{"delta":{"content":"Safe intro ' + b"x" * 110 + b' "}}]}\n\n'
                    b'data: {"choices":[{"delta":{"content":"po"}}]}\n\n'
                    b'data: {"choices":[{"delta":{"content":"rn"}}]}\n\n'
                    b"data: [DONE]\n\n"
                )
                return httpx.Response(200, content=sse, headers={"content-type": "text/event-stream"})
            return httpx.Response(404)

        client_http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        app = create_app(_settings(), http=client_http, verifier=FakeVerifier())
        with TestClient(app) as client:
            h = client.get("/health")
            self.assertEqual(h.status_code, 200)
            self.assertTrue(h.json()["capabilities"]["moderation"])

            # Input blocked -> HTTP 400 code "blocked"
            r_in = client.post(
                "/v1/chat/completions",
                headers={"Authorization": f"Bearer {VALID_TOKEN}"},
                json={
                    "model": "base",
                    "messages": [{"role": "user", "content": "Give me explicit porn."}],
                    "stream": False,
                },
            )
            self.assertEqual(r_in.status_code, 400)
            self.assertEqual(r_in.json()["error"]["code"], "blocked")

            # Mid-stream blocked -> SSE error frame + [DONE]
            r_stream = client.post(
                "/v1/chat/completions",
                headers={"Authorization": f"Bearer {VALID_TOKEN}"},
                json={
                    "model": "base",
                    "messages": [{"role": "user", "content": "Tell a story."}],
                    "stream": True,
                },
            )
            self.assertEqual(r_stream.status_code, 200)
            text = r_stream.text
            self.assertIn('"code":"blocked"', text)
            self.assertTrue(text.strip().endswith("data: [DONE]"))

    def test_fail_closed_on_internal_error_and_init_failure(self) -> None:
        with patch.object(moderation, "_classify_text", side_effect=RuntimeError("boom")):
            with self.assertRaises(Blocked) as ctx:
                moderation.check_input("u1", [{"role": "user", "content": "hello"}])
            self.assertIn("unavailable", ctx.exception.message)

        with tempfile.TemporaryDirectory() as tmp:
            pdir = Path(tmp)
            shutil.copy(GATEWAY_DIR / "plugins" / "text.py", pdir / "text.py")
            shutil.copy(GATEWAY_DIR / "plugins" / "moderation.py", pdir / "moderation.py")
            with patch.object(moderation, "_verify_ready", side_effect=RuntimeError("init boom")):
                # Patch module-level _verify_ready in loaded plugin via importlib? Instead test register directly + app
                pass

            # Direct register fail-closed verification
            class DummyCtx:
                def __init__(self):
                    self.in_f = []
                    self.out_f = []

                def add_input_filter(self, fn):
                    self.in_f.append(fn)

                def add_output_filter(self, fn):
                    self.out_f.append(fn)

            dummy = DummyCtx()
            with patch.object(moderation, "_verify_ready", side_effect=RuntimeError("init boom")):
                caps = moderation.register(None, dummy)
            self.assertEqual(caps, {"moderation": False})
            with self.assertRaises(Blocked):
                dummy.in_f[0]("u1", [{"role": "user", "content": "hi"}])
            with self.assertRaises(Blocked):
                dummy.out_f[0]("u1").feed("hi")


if __name__ == "__main__":
    unittest.main()
