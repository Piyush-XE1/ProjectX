"""Starts, kills and cuts off real server processes on this machine."""

from __future__ import annotations

import asyncio
import json
import os
import socket
import subprocess
import sys

from aiohttp import ClientError, ClientSession, ClientTimeout


def free_ports(count: int) -> list[int]:
    sockets = [socket.socket() for _ in range(count)]
    try:
        for s in sockets:
            s.bind(("127.0.0.1", 0))
        return [s.getsockname()[1] for s in sockets]
    finally:
        for s in sockets:
            s.close()


class Cluster:
    def __init__(self, size: int, data_dir: str, http: ClientSession):
        self.names = [f"n{i + 1}" for i in range(size)]
        self.addresses = {n: f"http://127.0.0.1:{p}" for n, p in zip(self.names, free_ports(size))}
        self.data_dir = data_dir
        self.http = http
        self.processes: dict[str, subprocess.Popen] = {}
        self.minority: set[str] = set()  # non-empty while the network is split
        self._check_size(size)

    def _check_size(self, size):
        """Reusing data with another cluster size would break the majority rule."""
        os.makedirs(self.data_dir, exist_ok=True)
        path = os.path.join(self.data_dir, "cluster.json")
        if os.path.exists(path):
            with open(path) as f:
                old = json.load(f)["size"]
            if old != size:
                raise SystemExit(f"{self.data_dir} belongs to a cluster of {old} servers. "
                                 f"Use --nodes {old}, or another folder with --data.")
        else:
            with open(path, "w") as f:
                json.dump({"size": size}, f)

    @property
    def quorum(self) -> int:
        return len(self.names) // 2 + 1

    def alive(self) -> list[str]:
        return [n for n in self.names
                if n in self.processes and self.processes[n].poll() is None]

    def start(self, name: str) -> None:
        if name in self.alive():
            return
        cluster = ",".join(f"{n}={a}" for n, a in self.addresses.items())
        self.processes[name] = subprocess.Popen(
            [sys.executable, "-m", "hydra", "node", "--id", name, "--cluster", cluster,
             "--data", os.path.join(self.data_dir, name),
             "--block", ",".join(self._blocked_for(name)), "--exit-with-parent"],
            stdin=subprocess.PIPE, cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

    def kill(self, name: str) -> None:
        """SIGKILL (TerminateProcess on Windows): no warning, no cleanup."""
        process = self.processes.pop(name, None)
        if process:
            process.kill()
            process.wait()
            process.stdin.close()

    def start_all(self) -> None:
        for n in self.names:
            self.start(n)

    def kill_all(self) -> None:
        for n in self.names:
            self.kill(n)

    def _blocked_for(self, name) -> list[str]:
        if not self.minority:
            return []
        return [n for n in self.names if (n in self.minority) != (name in self.minority)]

    async def split(self, minority) -> None:
        """Cut the network between `minority` and the rest. An empty set heals it."""
        self.minority = set(minority)

        async def apply(name):
            try:
                await (await self.http.post(f"{self.addresses[name]}/admin/block",
                                            json=self._blocked_for(name),
                                            timeout=ClientTimeout(total=2))).release()
            except (ClientError, OSError, asyncio.TimeoutError):
                pass  # it died; start() passes the list again
        await asyncio.gather(*(apply(n) for n in self.alive()))

    async def status(self) -> dict[str, dict | None]:
        async def ask(name):
            try:
                async with self.http.get(f"{self.addresses[name]}/status",
                                         timeout=ClientTimeout(total=0.5)) as r:
                    return await r.json()
            except (ClientError, OSError, asyncio.TimeoutError):
                return None
        alive = self.alive()
        found = dict(zip(alive, await asyncio.gather(*(ask(n) for n in alive))))
        return {n: found.get(n) for n in self.names}

    async def wait_for_leader(self, timeout=15.0) -> str:
        loop = asyncio.get_running_loop()
        end = loop.time() + timeout
        while loop.time() < end:
            leaders = [s for s in (await self.status()).values() if s and s["role"] == "leader"]
            if leaders:
                return max(leaders, key=lambda s: s["term"])["id"]
            await asyncio.sleep(0.02)
        raise TimeoutError("no leader elected")
