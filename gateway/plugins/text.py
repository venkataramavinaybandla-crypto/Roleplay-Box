# Role: Chat completions plugin proxying requests to llama-server with SSE filtering.
# Inputs: Authenticated POST /v1/chat/completions requests and GatewayContext.
# Output: JSON completions or SSE streams with input/output moderation and GPU locking.
# Threats: Leaked GPU/user slots on client disconnect, unbuffered SSE split frames, upstream hangs.
# Stack: json, typing, fastapi, httpx, limits
from __future__ import annotations

import json
from typing import Any, AsyncIterator

from fastapi import Depends, FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse
import httpx

from limits import Blocked, GatewayError, MAX_BODY_BYTES, validate_chat_request


def _sse_error_frame(code: str, message: str) -> bytes:
    payload = json.dumps({"error": {"code": code, "message": message}}, separators=(",", ":"))
    return f"data: {payload}\n\ndata: [DONE]\n\n".encode("utf-8")


async def _read_limited_json(request: Request) -> Any:
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > MAX_BODY_BYTES:
            raise GatewayError("too_large", "Request body too large.", 413)
        chunks.append(chunk)
    try:
        return json.loads(b"".join(chunks).decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise GatewayError("bad_request", "Invalid JSON body.", 400) from exc


def register(app: FastAPI, ctx: Any) -> dict[str, bool]:
    @app.post("/v1/chat/completions")
    async def chat_completions(request: Request, user_id: str = Depends(ctx.require_user)):
        body = await _read_limited_json(request)
        payload = validate_chat_request(body, ctx.settings.model_alias)

        for fn in list(ctx.input_filters):
            fn(user_id, payload["messages"])

        if not ctx.user_slots.try_acquire(user_id):
            raise GatewayError("busy", "Still replying to your last message.", 429)

        upstream_url = f"{ctx.settings.llama_url}/v1/chat/completions"

        if not payload["stream"]:
            try:
                async with ctx.gpu.acquire("text", 0):
                    try:
                        resp = await ctx.http.post(upstream_url, json=payload, timeout=120.0)
                    except httpx.RequestError as exc:
                        raise GatewayError("engine_down", "Text engine is unreachable.", 503) from exc
                    if resp.status_code != 200:
                        raise GatewayError("upstream_error", "Text engine returned an error.", 502)
                    data = resp.json()
                    filters = [f(user_id) for f in list(ctx.output_filters)]
                    if filters and isinstance(data, dict):
                        choices = data.get("choices")
                        if isinstance(choices, list) and choices and isinstance(choices[0], dict):
                            msg = choices[0].get("message")
                            if isinstance(msg, dict) and isinstance(msg.get("content"), str):
                                txt = msg["content"]
                                for flt in filters:
                                    txt = flt.feed(txt) + flt.flush()
                                msg["content"] = txt
                    return JSONResponse(data)
            finally:
                ctx.user_slots.release(user_id)

        gpu_cm = ctx.gpu.acquire("text", 0)
        try:
            await gpu_cm.__aenter__()
        except BaseException:
            ctx.user_slots.release(user_id)
            raise

        upstream_resp: httpx.Response | None = None
        try:
            req = ctx.http.build_request("POST", upstream_url, json=payload, timeout=120.0)
            upstream_resp = await ctx.http.send(req, stream=True)
            if upstream_resp.status_code != 200:
                await upstream_resp.aclose()
                raise GatewayError("upstream_error", "Text engine returned an error.", 502)
        except GatewayError:
            await gpu_cm.__aexit__(None, None, None)
            ctx.user_slots.release(user_id)
            raise
        except httpx.RequestError as exc:
            if upstream_resp is not None:
                await upstream_resp.aclose()
            await gpu_cm.__aexit__(None, None, None)
            ctx.user_slots.release(user_id)
            raise GatewayError("engine_down", "Text engine is unreachable.", 503) from exc
        except BaseException:
            if upstream_resp is not None:
                await upstream_resp.aclose()
            await gpu_cm.__aexit__(None, None, None)
            ctx.user_slots.release(user_id)
            raise

        async def event_stream() -> AsyncIterator[bytes]:
            assert upstream_resp is not None
            filters = [f(user_id) for f in list(ctx.output_filters)]
            try:
                if not filters:
                    async for raw_chunk in upstream_resp.aiter_raw():
                        yield raw_chunk
                    return

                buf = ""
                done_sent = False
                async for text_chunk in upstream_resp.aiter_text():
                    buf += text_chunk.replace("\r\n", "\n")
                    while "\n\n" in buf:
                        raw_event, buf = buf.split("\n\n", 1)
                        data_lines = []
                        for line in raw_event.split("\n"):
                            if line.startswith("data:"):
                                val = line[5:]
                                if val.startswith(" "):
                                    val = val[1:]
                                data_lines.append(val)
                        if not data_lines:
                            continue
                        joined = "\n".join(data_lines)
                        if joined == "[DONE]":
                            flushed = ""
                            for flt in filters:
                                flushed = flt.flush() if not flushed else flt.feed(flushed) + flt.flush()
                            if flushed:
                                extra = json.dumps({"choices": [{"delta": {"content": flushed}}]}, separators=(",", ":"))
                                yield f"data: {extra}\n\n".encode("utf-8")
                            yield b"data: [DONE]\n\n"
                            done_sent = True
                            return
                        try:
                            frame = json.loads(joined)
                        except ValueError:
                            yield f"data: {joined}\n\n".encode("utf-8")
                            continue

                        choices = frame.get("choices") if isinstance(frame, dict) else None
                        if isinstance(choices, list) and choices and isinstance(choices[0], dict):
                            delta = choices[0].get("delta")
                            if isinstance(delta, dict) and isinstance(delta.get("content"), str) and delta["content"]:
                                content = delta["content"]
                                for flt in filters:
                                    content = flt.feed(content)
                                delta["content"] = content
                        out_json = json.dumps(frame, separators=(",", ":"))
                        yield f"data: {out_json}\n\n".encode("utf-8")

                if not done_sent:
                    flushed = ""
                    for flt in filters:
                        flushed = flt.flush() if not flushed else flt.feed(flushed) + flt.flush()
                    if flushed:
                        extra = json.dumps({"choices": [{"delta": {"content": flushed}}]}, separators=(",", ":"))
                        yield f"data: {extra}\n\n".encode("utf-8")
                    yield b"data: [DONE]\n\n"
            except Blocked as exc:
                yield _sse_error_frame("blocked", exc.message)
            except httpx.RequestError:
                yield _sse_error_frame("engine_error", "Text engine stream failed.")
            finally:
                await upstream_resp.aclose()
                await gpu_cm.__aexit__(None, None, None)
                ctx.user_slots.release(user_id)

        return StreamingResponse(
            event_stream(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache, no-transform",
                "X-Accel-Buffering": "no",
            },
        )

    return {"text": True}
