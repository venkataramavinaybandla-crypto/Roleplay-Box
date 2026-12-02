# Role: Priority-ordered async GPU lock with bounded queue and timeout/cancel safety.
# Inputs: Task kind string, integer priority (lower runs first), queue/timeout settings.
# Output: Async context manager granting exclusive GPU access and status() snapshot.
# Threats: Deadlocks on cancelled waiters, unbounded queue memory, starvation of text jobs.
# Stack: asyncio, contextlib, heapq, typing, limits
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import heapq
from typing import AsyncIterator

from limits import GatewayError


class GpuBusy(GatewayError):
    def __init__(self, message: str = "GPU is busy, please retry shortly.") -> None:
        super().__init__("overloaded", message, 503, headers={"Retry-After": "5"})


class GpuLock:
    def __init__(self, max_queue: int = 8, wait_timeout_s: float = 60.0) -> None:
        self.max_queue = max(0, int(max_queue))
        self.wait_timeout_s = float(wait_timeout_s)
        self._busy = False
        self._holder: str | None = None
        self._seq = 0
        self._waiters: list[tuple[int, int, str, asyncio.Future[None]]] = []

    def _wake_next(self) -> None:
        while self._waiters:
            _prio, _seq, kind, fut = heapq.heappop(self._waiters)
            if not fut.done():
                self._busy = True
                self._holder = kind
                fut.set_result(None)
                return
        self._busy = False
        self._holder = None

    def _remove_waiter(self, target_fut: asyncio.Future[None]) -> None:
        self._waiters = [w for w in self._waiters if w[3] is not target_fut]
        heapq.heapify(self._waiters)

    def status(self) -> dict[str, object]:
        active_queued = sum(1 for w in self._waiters if not w[3].done())
        return {
            "busy": self._busy,
            "holder": self._holder,
            "queued": active_queued,
        }

    @asynccontextmanager
    async def acquire(self, kind: str, priority: int = 0) -> AsyncIterator[None]:
        if not self._busy and not self._waiters:
            self._busy = True
            self._holder = kind
        else:
            active_queued = sum(1 for w in self._waiters if not w[3].done())
            if active_queued >= self.max_queue:
                raise GpuBusy()

            loop = asyncio.get_running_loop()
            fut: asyncio.Future[None] = loop.create_future()
            self._seq += 1
            heapq.heappush(self._waiters, (priority, self._seq, kind, fut))

            try:
                await asyncio.wait_for(fut, timeout=self.wait_timeout_s)
            except asyncio.TimeoutError as exc:
                self._remove_waiter(fut)
                if fut.done() and not fut.cancelled():
                    self._wake_next()
                raise GpuBusy("Timed out waiting for GPU.") from exc
            except asyncio.CancelledError:
                self._remove_waiter(fut)
                if fut.done() and not fut.cancelled():
                    self._wake_next()
                raise

        try:
            yield
        finally:
            self._wake_next()
