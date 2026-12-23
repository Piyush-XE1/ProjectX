"""One database server: a Replica connected to a real network, clock and disk."""

from __future__ import annotations

import asyncio
import json
import os
import random
import sys
import threading
import time

from aiohttp import ClientError, ClientSession, ClientTimeout, WSMsgType, web

from .kv import error, validate
from .replica import Replica
from .storage import FileStorage

TICK = 0.02  # seconds. Heartbeat every 3 ticks, election after 20 to 40.
MAX_VALUE_BYTES = 16 * 1024
OUTBOX_LIMIT = 1000


class Node:
    def __init__(self, node_id: str, addresses: dict[str, str], data_dir: str, blocked=()):
        self.id = node_id
        self.addresses = addresses
        self.replica = Replica(node_id, list(addresses), FileStorage(data_dir), random.Random())
        self.blocked = set(blocked)  # peers we pretend not to reach (demo partitions)
        self.outbox = {p: [] for p in addresses if p != node_id}
        self.wake = {p: asyncio.Event() for p in self.outbox}
        self.pump_scheduled = False
        self.started = time.time()

    # ------------------------------------------------------------- engine

    def schedule_pump(self):
        """Everything that arrives before the loop comes round shares one fsync."""
        if not self.pump_scheduled:
            self.pump_scheduled = True
            asyncio.get_running_loop().call_soon(self._pump)

    def _pump(self):
        self.pump_scheduled = False
        try:
            messages = self.replica.pump()
        except BaseException as e:  # a node that cannot trust its disk must stop
            print(f"{self.id}: fatal: {e!r}", file=sys.stderr, flush=True)
            os._exit(1)
        for m in messages:
            peer = m["to"]
            if peer not in self.blocked and len(self.outbox[peer]) < OUTBOX_LIMIT:
                self.outbox[peer].append(m)
                self.wake[peer].set()

    async def tick_forever(self):
        loop = asyncio.get_running_loop()
        due = loop.time()
        while True:
            due = max(due + TICK, loop.time())  # after a stall, do not rush through ticks
            await asyncio.sleep(due - loop.time())
            self.replica.tick()
            self.schedule_pump()

    async def talk_to(self, peer: str, http: ClientSession):
        """Keep a connection to one peer. Raft tolerates lost messages, so on
        any problem we drop what is queued and start over."""
        while True:
            try:
                url = f"{self.addresses[peer]}/raft"
                ws = await asyncio.wait_for(http.ws_connect(url, max_msg_size=0), 0.5)
                async with ws:
                    # Reading is how we notice that the other side has gone.
                    closed = asyncio.create_task(ws.receive())
                    try:
                        while not closed.done():
                            batch, self.outbox[peer] = self.outbox[peer], []
                            self.wake[peer].clear()
                            if batch:
                                await ws.send_str(json.dumps(batch, separators=(",", ":")))
                            wake = asyncio.create_task(self.wake[peer].wait())
                            await asyncio.wait({wake, closed}, return_when=asyncio.FIRST_COMPLETED)
                            wake.cancel()
                    finally:
                        closed.cancel()
            except (ClientError, OSError, asyncio.TimeoutError):
                pass
            self.outbox[peer].clear()
            await asyncio.sleep(0.1)

    # ------------------------------------------------------------- HTTP

    async def on_raft(self, request):
        ws = web.WebSocketResponse(max_msg_size=0)
        await ws.prepare(request)
        async for frame in ws:
            if frame.type != WSMsgType.TEXT:
                break
            for m in json.loads(frame.data):
                if m["from"] not in self.blocked:
                    self.replica.step(m)
            self.schedule_pump()
        return ws

    async def _answer(self, start):
        future = asyncio.get_running_loop().create_future()
        start(lambda result: future.done() or future.set_result(result))
        self.schedule_pump()
        result = await future
        status = {"not_leader": 503, "timeout": 503, "stale_request": 409,
                  "wrong_type": 400, "bad_request": 400}.get(result.get("error"), 200)
        return web.json_response(result, status=status)

    async def on_op(self, request):
        try:
            command = await request.json()
        except ValueError:
            command = None
        problem = validate(command)
        if problem:
            return web.json_response(error("bad_request", problem), status=400)
        if len(json.dumps(command)) > MAX_VALUE_BYTES:
            return web.json_response(error("bad_request", "value is too large"), status=400)
        return await self._answer(lambda cb: self.replica.write(command, cb))

    async def on_get(self, request):
        key = request.match_info["key"]
        return await self._answer(lambda cb: self.replica.read(key, cb))

    async def on_status(self, request):
        r = self.replica.raft
        return web.json_response({
            "id": self.id, "role": r.role, "term": r.term, "leader": r.leader,
            "commit": r.commit, "applied": self.replica.applied, "last_index": r.log.last_index,
            "snapshot": r.snapshot.index if r.snapshot else 0,
            "keys": len(self.replica.kv.data), "pid": os.getpid(),
            "uptime": round(time.time() - self.started, 1)})

    async def on_block(self, request):
        self.blocked = set(await request.json())
        for peer in self.blocked & self.outbox.keys():
            self.outbox[peer].clear()
        return web.json_response({"ok": True})

    def app(self) -> web.Application:
        app = web.Application()
        app.add_routes([
            web.get("/raft", self.on_raft), web.post("/op", self.on_op),
            web.get("/kv/{key:.+}", self.on_get), web.get("/status", self.on_status),
            web.post("/admin/block", self.on_block)])
        return app


def exit_with_parent():
    """The control room holds our stdin open. When it dies, so do we."""
    def watch():
        sys.stdin.buffer.read()
        os._exit(0)
    threading.Thread(target=watch, daemon=True).start()


async def serve(node: Node):
    host, port = node.addresses[node.id].removeprefix("http://").rsplit(":", 1)
    runner = web.AppRunner(node.app(), access_log=None)
    await runner.setup()
    await web.TCPSite(runner, host, int(port)).start()
    async with ClientSession(timeout=ClientTimeout(total=None)) as http:
        await asyncio.gather(node.tick_forever(), *(node.talk_to(p, http) for p in node.outbox))


def main(args):
    if args.exit_with_parent:
        exit_with_parent()
    addresses = dict(pair.split("=", 1) for pair in args.cluster.split(","))
    blocked = [b for b in args.block.split(",") if b]

    async def start():
        await serve(Node(args.id, addresses, args.data, blocked))
    asyncio.run(start())
