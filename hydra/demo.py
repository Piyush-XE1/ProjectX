"""The control room: runs a cluster, lets people attack it, and keeps score.

The host page (secret link) can kill servers. The audience page can write
messages, and can attack too if the host allows it.
"""

from __future__ import annotations

import asyncio
import io
import json
import os
import random
import secrets
import socket
import statistics
import time
from collections import deque

import segno
from aiohttp import ClientSession, TCPConnector, web

from .client import Client, RequestError, Unavailable
from .cluster import Cluster

WEB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web")
WALL = "wall"
TRAFFIC = {"off": (0, 0), "steady": (8, 0.1), "max": (64, 0)}  # workers, pause


def lan_address() -> str:
    """This machine's address on the local network. Connecting a UDP socket
    sends nothing; it only makes the system choose a network interface."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("192.0.2.1", 9))
            return s.getsockname()[0]
        except OSError:
            return "127.0.0.1"


class Traffic:
    """Writers that audit the database on every single write.

    Each worker owns one counter and is the only one to increment it. After its
    N-th confirmed write the database must answer exactly N: less means a write
    was lost, more means one was applied twice.
    """

    def __init__(self, cluster: Cluster, http: ClientSession):
        self.cluster, self.http = cluster, http
        self.run = secrets.token_hex(4)
        self.tasks: list[asyncio.Task] = []
        self.mode = "off"
        self.confirmed = self.lost = self.duplicated = 0
        self.latencies: deque = deque(maxlen=1000)  # (finished at, seconds)
        self.recent: deque = deque()
        self.failover_start: float | None = None
        self.failover_ms: int | None = None
        self.stopping = asyncio.Event()

    async def set_mode(self, mode: str):
        self.stopping.set()  # let requests in flight finish: they count
        old, self.tasks = self.tasks, []
        self.stopping = asyncio.Event()
        self.mode = mode
        workers, pause = TRAFFIC[mode]
        generation = secrets.token_hex(3)
        self.tasks = [t for t in old if not t.done()] + [
            asyncio.create_task(self._worker(f"audit:{self.run}:{generation}:{i}", pause, self.stopping))
            for i in range(workers)]

    async def _worker(self, key, pause, stopping):
        client = Client(self.cluster.addresses, self.http)
        expected = 0
        while not stopping.is_set():
            started = time.monotonic()
            value = (await client.write("incr", key))["value"]
            now = time.monotonic()
            expected += 1
            self.confirmed += 1
            self.lost += max(0, expected - value)
            self.duplicated += max(0, value - expected)
            expected = value
            self.latencies.append((now, now - started))
            self.recent.append(now)
            if self.failover_start and started > self.failover_start:
                self.failover_ms = round((now - self.failover_start) * 1000)
                self.failover_start = None
            if pause:
                await asyncio.sleep(pause * (0.5 + random.random()))
        await client.write("delete", key)

    def leader_lost(self):
        if self.mode != "off":
            self.failover_start = time.monotonic()

    def stats(self) -> dict:
        now = time.monotonic()
        while self.recent and self.recent[0] < now - 1:
            self.recent.popleft()
        times = [s for t, s in self.latencies if t > now - 5]
        return {"mode": self.mode, "confirmed": self.confirmed, "lost": self.lost,
                "duplicated": self.duplicated, "per_second": len(self.recent),
                "median_ms": round(statistics.median(times) * 1000, 1) if times else None,
                "failover_ms": self.failover_ms, "recovering": self.failover_start is not None}


class ControlRoom:
    def __init__(self, cluster: Cluster, http: ClientSession, join_url: str):
        self.cluster, self.http, self.join_url = cluster, http, join_url
        self.host_token = secrets.token_urlsafe(9)
        self.traffic = Traffic(cluster, http)
        self.wall_client = Client(cluster.addresses, http)
        self.wall: list = []
        self.wall_ok = False
        self.open_chaos = False
        self.monkey = False
        self.nodes: dict[str, dict | None] = {}
        self.leader: str | None = None
        self.events: deque = deque(maxlen=60)
        self.event_id = 0
        self.sockets: set[web.WebSocketResponse] = set()
        self.last_post: dict[str, float] = {}
        self.last_attack: dict[str, float] = {}
        self.action_lock = asyncio.Lock()

    def log(self, kind: str, text: str):
        self.event_id += 1
        self.events.append({"id": self.event_id, "at": time.time(), "kind": kind, "text": text})

    # ------------------------------------------------------------- actions

    def kill(self, name, who):
        if name in self.cluster.alive():
            if name == self.leader:
                self.traffic.leader_lost()
            self.cluster.kill(name)
            self.log("kill", f"{who} killed {name}" + (", the leader" if name == self.leader else ""))

    def revive(self, name, who):
        if name not in self.cluster.alive():
            self.cluster.start(name)
            self.log("revive", f"{who} restarted {name}")

    async def act(self, action: str, node: str | None, value, who: str) -> str | None:
        """Perform one chaos action. Returns a problem, or None."""
        cluster = self.cluster
        if action in ("kill", "revive"):
            if node not in cluster.names:
                return "no such server"
            getattr(self, action)(node, who)
        elif action == "kill_leader":
            if self.leader not in cluster.alive():
                return "there is no leader right now"
            self.kill(self.leader, who)
        elif action == "revive_all":
            for n in cluster.names:
                self.revive(n, who)
        elif action == "blackout":
            self.traffic.failover_start = None  # how long it stays off is up to people
            cluster.kill_all()
            self.log("kill", f"{who} pulled the plug on every server")
        elif action == "split":
            # Isolate the leader with as many others as still leaves a minority.
            others = [n for n in cluster.names if n != self.leader]
            first = [self.leader] if self.leader else []
            minority = (first + random.sample(others, len(others)))[: len(cluster.names) - cluster.quorum]
            self.traffic.leader_lost()
            await cluster.split(minority)
            self.log("split", f"{who} cut {' and '.join(sorted(minority))} off from the others")
        elif action == "heal":
            if cluster.minority:
                await cluster.split(())
                self.log("revive", f"{who} reconnected the network")
        elif action == "monkey":
            self.monkey = bool(value)
            self.log("info", f"Chaos monkey {'released' if self.monkey else 'caged'}")
        elif action == "traffic":
            if value not in TRAFFIC:
                return "unknown traffic mode"
            await self.traffic.set_mode(value)
        elif action == "open_chaos":
            self.open_chaos = bool(value)
            self.log("info", "The audience may attack" if self.open_chaos else "Only the host may attack")
        elif action == "clear_wall":
            try:
                await self.wall_client.write("delete", WALL, deadline=3)
            except Unavailable as e:
                return str(e)
            self.wall = []
        else:
            return "unknown action"
        return None

    # ------------------------------------------------------------- background

    async def watch(self):
        """Poll the servers, notice elections, push the state to every browser."""
        had_quorum = None
        while True:
            nodes = await self.cluster.status()
            self.nodes = nodes
            leaders = [s for s in nodes.values() if s and s["role"] == "leader"]
            top = max(leaders, key=lambda s: s["term"], default=None)
            leader = top["id"] if top else None
            if leader and leader != self.leader:
                self.log("leader", f"{leader} was elected leader for term {top['term']}")
            self.leader = leader
            quorum = self.reachable() >= self.cluster.quorum
            if had_quorum is not None and quorum != had_quorum:
                self.log("info", "A majority is back: writes resume" if quorum
                         else "No majority left: writes wait, nothing is lost")
            had_quorum = quorum
            if self.sockets:
                message = json.dumps(self.state())
                await asyncio.gather(*(self._push(ws, message) for ws in list(self.sockets)))
            await asyncio.sleep(0.1)

    async def _push(self, ws, message):
        try:
            await asyncio.wait_for(ws.send_str(message), 1)
        except (OSError, RuntimeError, asyncio.TimeoutError):
            self.sockets.discard(ws)  # gone or too slow; the page reconnects

    async def read_wall(self):
        """Read the wall back from the database, from a random server each time."""
        while True:
            try:
                self.wall = await self.wall_client.get(WALL, deadline=1) or []
                self.wall_ok = True
            except (Unavailable, RequestError):
                self.wall_ok = False
            await asyncio.sleep(0.25)

    async def monkey_business(self):
        """Kill random servers for ever, but always leave a majority."""
        while True:
            await asyncio.sleep(1.5 + random.random() * 1.5)
            if not self.monkey:
                continue
            async with self.action_lock:
                alive = self.cluster.alive()
                down = [n for n in self.cluster.names if n not in alive]
                if len(alive) > self.cluster.quorum and (not down or random.random() < 0.5):
                    self.kill(random.choice(alive), "Chaos monkey")
                elif down:
                    self.revive(random.choice(down), "Chaos monkey")

    def reachable(self) -> int:
        """Size of the largest group of running servers that can talk together."""
        up = {n for n, s in self.nodes.items() if s}
        return max(len(up & self.cluster.minority), len(up - self.cluster.minority))

    def state(self) -> dict:
        return {"nodes": [{"id": n, "up": s is not None, "cut": n in self.cluster.minority,
                           **(s or {})} for n, s in self.nodes.items()],
                "leader": self.leader, "quorum": self.cluster.quorum,
                "available": self.reachable() >= self.cluster.quorum,
                "split": bool(self.cluster.minority), "monkey": self.monkey,
                "open_chaos": self.open_chaos, "traffic": self.traffic.stats(),
                "wall": self.wall[-40:], "wall_total": len(self.wall), "wall_ok": self.wall_ok,
                "events": list(self.events)[-14:], "join_url": self.join_url}

    # ------------------------------------------------------------- web

    def is_host(self, request) -> bool:
        return secrets.compare_digest(request.headers.get("X-Host-Token", "").encode(),
                                      self.host_token.encode())

    async def on_ws(self, request):
        ws = web.WebSocketResponse(heartbeat=20)
        await ws.prepare(request)
        self.sockets.add(ws)
        try:
            async for _ in ws:
                pass
        finally:
            self.sockets.discard(ws)
        return ws

    @staticmethod
    def _too_fast(table: dict, who: str, gap: float) -> bool:
        now = time.monotonic()
        if now - table.get(who, -gap) < gap:
            return True
        table[who] = now
        return False

    async def on_post(self, request):
        try:
            body = await request.json()
            name = " ".join(str(body.get("name", "")).split())[:20]
            text = " ".join(str(body.get("text", "")).split())[:140]
        except (ValueError, AttributeError):
            return web.json_response({"ok": False, "message": "Bad request"}, status=400)
        if not text:
            return web.json_response({"ok": False, "message": "Write something first"}, status=400)
        if self._too_fast(self.last_post, request.remote, 0.5):
            return web.json_response({"ok": False, "message": "Slow down a little"}, status=429)
        started = time.monotonic()
        client = Client(self.cluster.addresses, self.http)
        try:
            await client.write("append", WALL, deadline=20, max=200,
                               value={"id": secrets.token_hex(4), "name": name or "Someone",
                                      "text": text, "at": time.time()})
        except Unavailable:
            return web.json_response({"ok": False, "message": "No majority of servers is up, so the "
                                      "message is not confirmed. It may still appear."}, status=503)
        return web.json_response({"ok": True, "ms": round((time.monotonic() - started) * 1000)})

    async def on_act(self, request):
        host = self.is_host(request)
        try:
            body = await request.json()
            action, node, value = body.get("action"), body.get("node"), body.get("value")
            name = " ".join(str(body.get("name", "")).split())[:20]
        except (ValueError, AttributeError):
            return web.json_response({"ok": False, "message": "Bad request"}, status=400)
        if not host:
            if not self.open_chaos or action not in ("kill", "revive"):
                return web.json_response({"ok": False, "message": "Only the host can do that"}, status=403)
            if self._too_fast(self.last_attack, request.remote, 2):
                return web.json_response({"ok": False, "message": "Wait 2 seconds between attacks"}, status=429)
        async with self.action_lock:
            problem = await self.act(action, node, value, "Host" if host else name or "Someone")
        if problem:
            return web.json_response({"ok": False, "message": problem}, status=409)
        return web.json_response({"ok": True})

    async def on_qr(self, request):
        out = io.BytesIO()
        segno.make(self.join_url, error="m").save(out, kind="svg", border=0, xmldecl=False,
                                                  omitsize=True, dark="#101a33")
        return web.Response(body=out.getvalue(), content_type="image/svg+xml")

    def app(self) -> web.Application:
        async def page(request):
            return web.FileResponse(os.path.join(WEB, "index.html"),
                                    headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})
        app = web.Application(client_max_size=16 * 1024)
        app.add_routes([
            web.get("/", page), web.get("/host", page), web.get("/ws", self.on_ws),
            web.get("/qr.svg", self.on_qr), web.post("/api/post", self.on_post),
            web.post("/api/act", self.on_act)])
        app.router.add_static("/static", WEB)
        return app


async def run(args):
    async with ClientSession(connector=TCPConnector(limit=0)) as http:
        cluster = Cluster(args.nodes, args.data, http)
        shown_host = lan_address() if args.host == "0.0.0.0" else args.host
        room = ControlRoom(cluster, http, f"http://{shown_host}:{args.port}/")
        runner = web.AppRunner(room.app(), access_log=None, shutdown_timeout=1)
        await runner.setup()
        try:
            try:
                await web.TCPSite(runner, args.host, args.port).start()
            except OSError as e:
                raise SystemExit(f"Cannot use port {args.port} ({e.strerror}). Try --port 8080.")
            cluster.start_all()
            await cluster.wait_for_leader()
            await room.traffic.set_mode("steady")
            local = "127.0.0.1" if args.host == "0.0.0.0" else args.host
            print(f"\n  Hydra is running with {args.nodes} servers.\n\n"
                  f"  Your control room (keep this link private):\n"
                  f"    http://{local}:{args.port}/host#{room.host_token}\n\n"
                  f"  For everyone else on your Wi-Fi:\n    {room.join_url}\n\n"
                  f"  Press Ctrl+C to stop. Data stays in {os.path.abspath(args.data)}\n", flush=True)
            await asyncio.gather(room.watch(), room.read_wall(), room.monkey_business())
        finally:
            cluster.kill_all()
            await runner.cleanup()
