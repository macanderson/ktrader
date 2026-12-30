"""One polite client for Kalshi's public API, shared by every fetch program that runs at the same time.

Kalshi gives one client 200 tokens a second and a bucket of 600 (https://docs.kalshi.com, "Rate limits and tiers").
A list costs 100 tokens, candles 50, a chart or a page of archived trades 10.  A refused call says in its headers
how many tokens are left.

All processes on one machine take their tokens from the same file, so their sum stays under ``KALSHI_TOKENS`` a second
(150 unless told otherwise), however many run side by side.  An address can be shared with strangers: the bucket is then
often empty before we ask.  A refused call waits, a little longer each time, and never less than the refill takes.
401, 403 and 451 stop the program.
"""

from __future__ import annotations

import fcntl
import os
import random
import struct
import tempfile
import threading
import time
from pathlib import Path

import httpx

BASE = "https://api.elections.kalshi.com/trade-api/v2"
USER_AGENT = "research-fetch/1.0 (python-httpx)"
REFILL = 200  # tokens a second, documented
TOKENS = min(float(os.environ.get("KALSHI_TOKENS", 150)), 190)
ASK = 10  # what every try takes from our own budget, let through or not; a dearer answer takes the rest afterwards


class Refused(RuntimeError):
    """Kalshi does not want us here.  Never tried again."""


class Bad(RuntimeError):
    """An answer that trying again does not change."""


class Budget:
    """A pace shared by every thread and process on this machine."""

    def __init__(self, path: Path | None = None, tokens: float = TOKENS) -> None:
        self.path = path or Path(tempfile.gettempdir()) / "kalshi-budget"
        self.tokens = tokens

    def take(self, cost: float) -> None:
        handle = os.open(self.path, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(handle, fcntl.LOCK_EX)
            raw = os.pread(handle, 8, 0)
            now = time.monotonic()  # one clock for all processes on Linux and macOS
            turn = struct.unpack("d", raw)[0] if len(raw) == 8 else now
            if turn > now + 120:  # written before a restart of the machine
                turn = now
            turn = max(turn, now - 0.5)
            os.pwrite(handle, struct.pack("d", turn + cost / self.tokens), 0)
        finally:
            os.close(handle)
        if turn > now:
            time.sleep(turn - now)


class Kalshi:
    def __init__(self, budget: Budget | None = None, connections: int = 8) -> None:
        self.budget = budget or Budget()
        self.http = httpx.Client(
            timeout=60,
            limits=httpx.Limits(max_connections=connections, max_keepalive_connections=connections),
            headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
        )
        self.lock = threading.Lock()
        self.answered = self.refused = self.errors = 0

    def get(self, path: str, patience: float = 3600, **params: object) -> dict | None:
        """The answer, or None when Kalshi does not know the thing asked for (404)."""
        params = {k: v for k, v in params.items() if v is not None}
        started, waits, errors = time.monotonic(), 0, 0
        while True:
            self.budget.take(ASK)
            try:
                r = self.http.get(BASE + path, params=params)
            except httpx.HTTPError as error:
                errors += 1
                with self.lock:
                    self.errors += 1
                if errors > 12:
                    raise Bad(f"{path}: {error!r}") from error
                time.sleep(min(30, 0.5 * 2**errors) * random.uniform(0.7, 1.3))
                continue
            if r.status_code in (401, 403, 451):
                raise Refused(f"HTTP {r.status_code} on {path}: {r.text[:300]}")
            cost = float(r.headers.get("x-ratelimit-cost") or 10)
            if r.status_code == 429:
                with self.lock:
                    self.refused += 1
                if time.monotonic() - started > patience:
                    raise TimeoutError(f"{path}: told to wait for {patience:.0f} s")
                left = float(r.headers.get("x-ratelimit-remaining") or 0)
                waits += 1
                time.sleep(max((cost - left) / REFILL, 0) + min(2.5, 0.25 * 1.15**waits) * random.uniform(0.5, 1.5))
                continue
            if r.status_code >= 500:
                errors += 1
                with self.lock:
                    self.errors += 1
                if errors > 12:
                    raise Bad(f"HTTP {r.status_code} on {path}: {r.text[:300]}")
                time.sleep(min(30, 0.5 * 2**errors) * random.uniform(0.7, 1.3))
                continue
            if cost > ASK:
                self.budget.take(cost - ASK)
            with self.lock:
                self.answered += 1
            if r.status_code == 404:
                return None
            if r.status_code != 200:
                raise Bad(f"HTTP {r.status_code} on {path}: {r.text[:300]}")
            return r.json()

    def pages(self, path: str, key: str, cursor: str | None = None, **params: object):
        """Every page of a list, with the cursor of the next one: ``(rows, cursor)``."""
        seen: set[str] = set()
        while True:
            answer = self.get(path, cursor=cursor or None, **params) or {}
            cursor = answer.get("cursor") or ""
            if cursor in seen:
                cursor = ""
            yield answer.get(key) or [], cursor
            if not cursor:
                return
            seen.add(cursor)

    def told(self) -> str:
        return f"{self.answered:,} answers, told to wait {self.refused:,} times, {self.errors} errors"
