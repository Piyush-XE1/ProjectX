"""Client library: finds the leader, retries safely, applies every write once."""

from __future__ import annotations

import asyncio
import random
import time
import uuid
from urllib.parse import quote

from aiohttp import ClientError, ClientSession, ClientTimeout
from yarl import URL


class Unavailable(Exception):
    """No answer before the deadline. The write may or may not have happened."""


class RequestError(Exception):
    """The database understood the request and refused it."""


class Client:
    def __init__(self, addresses: dict[str, str], http: ClientSession):
        self.addresses = addresses
        self.http = http
        self.id = uuid.uuid4().hex
        self.seq = 0
        self.leader: str | None = None
        self.lock = asyncio.Lock()
        self.timeout = ClientTimeout(total=2, sock_connect=0.3)

    async def write(self, op: str, key: str, deadline: float | None = None, **fields) -> dict:
        """Retries until answered, always with the same sequence number, so the
        write happens exactly once however many times it was sent."""
        async with self.lock:  # one request in flight per client id
            self.seq += 1
            command = {"client": self.id, "seq": self.seq, "op": op, "key": key, **fields}
            return await self._until_answered(
                lambda url: self.http.post(f"{url}/op", json=command, timeout=self.timeout), deadline)

    async def get(self, key: str, deadline: float | None = None, node: str | None = None):
        """Linearizable read. Any node can answer; by default a random one does."""
        path = quote(key, safe="")
        result = await self._until_answered(
            lambda url: self.http.get(URL(f"{url}/kv/{path}", encoded=True), timeout=self.timeout), deadline,
            target=node or random.choice(list(self.addresses)))
        return result["value"]

    async def _until_answered(self, send, deadline, target=None) -> dict:
        end = time.monotonic() + deadline if deadline else float("inf")
        target = target or self.leader or random.choice(list(self.addresses))
        while time.monotonic() < end:
            hint = None
            try:
                async with send(self.addresses[target]) as response:
                    result = await response.json()
                if result["ok"]:
                    self.leader = target
                    return result
                if response.status != 503:
                    raise RequestError(result["message"])
                hint = result.get("leader")
            except (ClientError, OSError, asyncio.TimeoutError):
                pass
            if hint and hint != target:
                target = hint
            else:
                target = random.choice([a for a in self.addresses if a != target] or [target])
                await asyncio.sleep(0.02 + random.random() * 0.03)
        raise Unavailable("no majority of servers answered in time")
