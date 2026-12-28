"""Live dispatches only. The proxy never waits for a dashboard reader."""

import asyncio
import json
from collections import Counter
from dataclasses import dataclass, field

from aiohttp import web


@dataclass(eq=False)
class Subscriber:
    pending: list[str] = field(default_factory=list)
    overflow: Counter[str] = field(default_factory=Counter)
    wake: asyncio.Event = field(default_factory=asyncio.Event)
    closed: bool = False

    def record(self, url: str) -> None:
        # Retain dispatch order at demo rates. Bound memory for a slow reader
        # by grouping excess requests to each destination, preserving counts.
        if len(self.pending) < 16:
            self.pending.append(url)
        else:
            self.overflow[url] += 1
        self.wake.set()

    def take(self) -> list[tuple[str, int]]:
        routes = [(url, 1) for url in self.pending]
        routes.extend(self.overflow.items())
        self.pending.clear()
        self.overflow.clear()
        self.wake.clear()
        return routes


class TrafficFeed:
    def __init__(self) -> None:
        self.readers: set[Subscriber] = set()

    def record(self, url: str) -> None:
        for reader in self.readers:
            reader.record(url)

    def reset(self) -> None:
        for reader in self.readers:
            reader.closed = True
            reader.wake.set()
        self.readers.clear()

    async def stream(self, request: web.Request) -> web.StreamResponse:
        reader = Subscriber()
        self.readers.add(reader)
        response = web.StreamResponse(headers={"Content-Type": "application/x-ndjson"})
        try:
            await response.prepare(request)
            await response.write(b"[]\n")
            while not reader.closed:
                try:
                    await asyncio.wait_for(reader.wake.wait(), timeout=5)
                    await asyncio.sleep(0.04)
                except TimeoutError:
                    pass
                if reader.closed:
                    break
                line = json.dumps(reader.take(), separators=(",", ":")) + "\n"
                async with asyncio.timeout(5):
                    await response.write(line.encode())
        except (ConnectionError, TimeoutError):
            pass
        finally:
            self.readers.discard(reader)
        return response
