"""One polite client for Kalshi's public API, shared by every fetch program that runs at the same time.

Kalshi gives one client 200 tokens a second and a bucket of 600 (https://docs.kalshi.com, "Rate limits and tiers").
A list costs 100 tokens, candles 50, a chart or a page of archived trades 10.  A refused call says in its headers
how many tokens are left.

All programs on one machine form one stream: one request at a time, at ``KALSHI_TOKENS`` a second (150 unless told
otherwise), however many run side by side.  An address can be shared with strangers, so the bucket can be empty before we
ask.  A refused call makes every program wait: as long as ``Retry-After`` says, and without that header a wait that
doubles from one second to a minute, with some randomness.  The next answer ends the doubling.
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
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

import httpx

BASE = "https://api.elections.kalshi.com/trade-api/v2"
USER_AGENT = "research-fetch/1.0 (python-httpx)"
REFILL = 200  # tokens a second, documented
TOKENS = min(float(os.environ.get("KALSHI_TOKENS", 150)), 190)
LONGEST = 64  # seconds, before the randomness


class Refused(RuntimeError):
    """Kalshi does not want us here.  Never tried again."""


class Bad(RuntimeError):
    """An answer that trying again does not change."""


def wait_after(refusals: int, headers: httpx.Headers, cost: float) -> float:
    """Seconds to stay silent after this many refusals in a row."""
    try:
        return max(float(headers["retry-after"]), 0.1) * random.uniform(1, 1.2)
    except (KeyError, ValueError):
        left = float(headers.get("x-ratelimit-remaining") or 0)
        return max((cost - left) / REFILL, min(LONGEST, 2.0 ** (refusals - 1))) * random.uniform(1, 1.5)


class Stream:
    """One request at a time for every thread and program on this machine.

    The file holds the time of the next request and the refusals in a row, so a refusal quiets all programs.
    """

    def __init__(self, path: Path | None = None, tokens: float = TOKENS) -> None:
        self.path = path or Path(tempfile.gettempdir()) / "kalshi-stream"
        self.tokens = tokens

    @contextmanager
    def turn(self) -> Iterator[Callable[[float, bool], None]]:
        """Waits for its turn, and gives back what to call with the wait that follows, and whether it was a refusal."""
        handle = os.open(self.path, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(handle, fcntl.LOCK_EX)
            raw = os.pread(handle, 16, 0)
            at, self.refusals = struct.unpack("dq", raw) if len(raw) == 16 else (0.0, 0)
            ahead = at - time.time()
            if ahead > 0:
                time.sleep(ahead)

            def then(wait: float, refused: bool) -> None:
                os.pwrite(handle, struct.pack("dq", time.time() + wait, self.refusals + 1 if refused else 0), 0)

            yield then
        finally:
            os.close(handle)


class Kalshi:
    def __init__(self, stream: Stream | None = None, connections: int = 2) -> None:
        self.stream = stream or Stream()
        self.http = httpx.Client(
            timeout=60,
            limits=httpx.Limits(max_connections=connections, max_keepalive_connections=connections),
            headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
        )
        self.lock = threading.Lock()
        self.answered = self.refused = self.errors = 0

    def get(self, path: str, patience: float = 4 * 3600, **params: object) -> dict | None:
        """The answer, or None when Kalshi does not know the thing asked for (404)."""
        params = {k: v for k, v in params.items() if v is not None}
        started, errors = time.monotonic(), 0
        while True:
            try:
                with self.stream.turn() as then:
                    asked = time.time()
                    r = self.http.get(BASE + path, params=params)
                    cost = float(r.headers.get("x-ratelimit-cost") or 10)
                    if r.status_code == 429:
                        then(wait_after(self.stream.refusals + 1, r.headers, cost), True)
                    else:
                        then(asked + cost / self.stream.tokens - time.time(), False)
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
            if r.status_code == 429:
                with self.lock:
                    self.refused += 1
                if time.monotonic() - started > patience:
                    raise TimeoutError(f"{path}: told to wait for {patience:.0f} s")
                continue
            if r.status_code >= 500:
                errors += 1
                with self.lock:
                    self.errors += 1
                if errors > 12:
                    raise Bad(f"HTTP {r.status_code} on {path}: {r.text[:300]}")
                time.sleep(min(30, 0.5 * 2**errors) * random.uniform(0.7, 1.3))
                continue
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
