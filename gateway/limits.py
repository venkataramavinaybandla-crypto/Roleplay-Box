# Role: Request validation, rate limiting, concurrency slots, and gateway exceptions.
# Inputs: Request JSON payloads, user/IP keys, and served model alias.
# Output: Validated chat payloads, rate/slot decisions, and structured GatewayError exceptions.
# Threats: Memory exhaustion from unbounded rate-limiter keys, oversized payloads, type confusion.
# Stack: collections, math, time, typing
from __future__ import annotations

from collections import OrderedDict
import math
import time
from typing import Any, Callable

MAX_BODY_BYTES = 262144
VALID_ROLES = frozenset({"system", "user", "assistant"})


class GatewayError(Exception):
    def __init__(
        self,
        code: str,
        message: str,
        status: int,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
        self.headers = headers or {}


class Blocked(GatewayError):
    def __init__(self, message: str = "Content blocked by moderation.") -> None:
        super().__init__("blocked", message, 400)


class RateLimiter:
    def __init__(
        self,
        rate_per_min: float,
        burst: float,
        clock: Callable[[], float] = time.monotonic,
        max_keys: int = 5000,
    ) -> None:
        self.rate_per_sec = float(rate_per_min) / 60.0
        self.burst = float(burst)
        self.clock = clock
        self.max_keys = max_keys
        self._buckets: OrderedDict[str, tuple[float, float]] = OrderedDict()

    def check(self, key: str) -> tuple[bool, int]:
        now = self.clock()
        if key in self._buckets:
            tokens, last = self._buckets[key]
            self._buckets.move_to_end(key)
            tokens = min(self.burst, tokens + max(0.0, now - last) * self.rate_per_sec)
        else:
            if len(self._buckets) >= self.max_keys:
                self._buckets.popitem(last=False)
            tokens = self.burst

        if tokens >= 1.0:
            self._buckets[key] = (tokens - 1.0, now)
            return True, 0

        self._buckets[key] = (tokens, now)
        if self.rate_per_sec <= 0:
            return False, 60
        retry_after = max(1, math.ceil((1.0 - tokens) / self.rate_per_sec))
        return False, retry_after


class UserSlots:
    def __init__(self, max_concurrent: int = 1) -> None:
        self.max_concurrent = max(1, int(max_concurrent))
        self._active: dict[str, int] = {}

    def try_acquire(self, user_id: str) -> bool:
        count = self._active.get(user_id, 0)
        if count >= self.max_concurrent:
            return False
        self._active[user_id] = count + 1
        return True

    def release(self, user_id: str) -> None:
        count = self._active.get(user_id, 0)
        if count <= 1:
            self._active.pop(user_id, None)
        else:
            self._active[user_id] = count - 1


def _is_number(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val)


def validate_chat_request(body: Any, served_alias: str) -> dict[str, Any]:
    if not isinstance(body, dict):
        raise GatewayError("bad_request", "Request body must be a JSON object.", 400)

    model = body.get("model")
    if model != served_alias:
        raise GatewayError(
            "model_not_loaded",
            f'Model "{model}" is not loaded; served model is "{served_alias}".',
            400,
        )

    messages = body.get("messages")
    if not isinstance(messages, list) or not (1 <= len(messages) <= 60):
        raise GatewayError("bad_request", "messages must be a list of 1 to 60 items.", 400)

    clean_messages: list[dict[str, str]] = []
    total_chars = 0
    for msg in messages:
        if not isinstance(msg, dict):
            raise GatewayError("bad_request", "Each message must be an object.", 400)
        role = msg.get("role")
        content = msg.get("content")
        if role not in VALID_ROLES:
            raise GatewayError("bad_request", "Message role must be system, user, or assistant.", 400)
        if not isinstance(content, str) or len(content) == 0 or len(content) > 20000:
            raise GatewayError("bad_request", "Message content must be a non-empty string up to 20000 chars.", 400)
        total_chars += len(content)
        if total_chars > 120000:
            raise GatewayError("bad_request", "Total message content exceeds 120000 chars.", 400)
        clean_messages.append({"role": role, "content": content})

    temperature = body.get("temperature", 0.85)
    if not _is_number(temperature) or not (0 <= float(temperature) <= 2):
        raise GatewayError("bad_request", "temperature must be a number between 0 and 2.", 400)

    max_tokens = body.get("max_tokens", 512)
    if isinstance(max_tokens, bool) or not isinstance(max_tokens, int) or not (1 <= max_tokens <= 1024):
        raise GatewayError("bad_request", "max_tokens must be an integer between 1 and 1024.", 400)

    stream = body.get("stream", True)
    if not isinstance(stream, bool):
        raise GatewayError("bad_request", "stream must be a boolean.", 400)

    out: dict[str, Any] = {
        "model": served_alias,
        "messages": clean_messages,
        "temperature": float(temperature),
        "max_tokens": max_tokens,
        "stream": stream,
    }

    if "top_p" in body and body["top_p"] is not None:
        top_p = body["top_p"]
        if not _is_number(top_p) or not (0 <= float(top_p) <= 1):
            raise GatewayError("bad_request", "top_p must be a number between 0 and 1.", 400)
        out["top_p"] = float(top_p)

    if "stop" in body and body["stop"] is not None:
        stop = body["stop"]
        if (
            not isinstance(stop, list)
            or len(stop) > 4
            or any(not isinstance(s, str) or len(s) > 32 for s in stop)
        ):
            raise GatewayError("bad_request", "stop must be a list of at most 4 strings up to 32 chars.", 400)
        out["stop"] = list(stop)

    return out
