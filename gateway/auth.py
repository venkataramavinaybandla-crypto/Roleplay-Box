# Role: Verifies Supabase user access tokens via Auth API with bounded TTL caching.
# Inputs: Authorization header, Supabase URL, anon key, and shared httpx.AsyncClient.
# Output: Verified user_id string or GatewayError (401 unauthorized / 503 auth_unavailable).
# Threats: Token leakage in logs, unbounded cache growth, upstream auth outage hangs.
# Stack: collections, hashlib, re, time, typing, httpx, limits
from __future__ import annotations

from collections import OrderedDict
import hashlib
import re
import time
from typing import Callable

import httpx

from limits import GatewayError

TOKEN_RE = re.compile(r"^[A-Za-z0-9._-]{20,4096}$")


def bearer_from_header(value: str | None) -> str | None:
    if not isinstance(value, str):
        return None
    parts = value.strip().split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    token = parts[1].strip()
    return token or None


class SupabaseVerifier:
    def __init__(
        self,
        supabase_url: str,
        anon_key: str,
        http: httpx.AsyncClient,
        ttl_s: float = 60.0,
        max_entries: int = 1000,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.user_endpoint = f"{supabase_url.rstrip('/')}/auth/v1/user"
        self.anon_key = anon_key
        self.http = http
        self.ttl_s = float(ttl_s)
        self.max_entries = max(1, int(max_entries))
        self.clock = clock
        self._cache: OrderedDict[str, tuple[str | None, float]] = OrderedDict()

    def _put(self, key: str, user_id: str | None, ttl: float) -> None:
        if key in self._cache:
            self._cache.move_to_end(key)
        elif len(self._cache) >= self.max_entries:
            self._cache.popitem(last=False)
        self._cache[key] = (user_id, self.clock() + ttl)

    async def verify(self, token: str | None) -> str:
        if not isinstance(token, str) or not TOKEN_RE.match(token):
            raise GatewayError("unauthorized", "Missing or malformed access token.", 401)

        key = hashlib.sha256(token.encode("utf-8")).hexdigest()
        now = self.clock()
        if key in self._cache:
            cached_uid, expires_at = self._cache[key]
            if now < expires_at:
                self._cache.move_to_end(key)
                if cached_uid is None:
                    raise GatewayError("unauthorized", "Invalid or expired access token.", 401)
                return cached_uid
            self._cache.pop(key, None)

        try:
            resp = await self.http.get(
                self.user_endpoint,
                headers={
                    "apikey": self.anon_key,
                    "Authorization": f"Bearer {token}",
                },
                timeout=5.0,
            )
        except (httpx.TimeoutException, httpx.RequestError) as exc:
            raise GatewayError("auth_unavailable", "Authentication service unavailable.", 503) from exc

        if resp.status_code == 200:
            try:
                data = resp.json()
            except ValueError as exc:
                raise GatewayError("auth_unavailable", "Invalid auth response.", 503) from exc
            uid = data.get("id") if isinstance(data, dict) else None
            if isinstance(uid, str) and uid:
                self._put(key, uid, self.ttl_s)
                return uid
            raise GatewayError("auth_unavailable", "Auth response missing user id.", 503)

        if resp.status_code in (401, 403):
            self._put(key, None, 10.0)
            raise GatewayError("unauthorized", "Invalid or expired access token.", 401)

        raise GatewayError("auth_unavailable", "Authentication service unavailable.", 503)
