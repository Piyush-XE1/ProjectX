"""Real processes, real sockets, real SIGKILL."""

import asyncio
import json

import pytest
from aiohttp import ClientSession, TCPConnector
from aiohttp.test_utils import TestClient, TestServer

from hydra.client import Client, RequestError, Unavailable
from hydra.cluster import Cluster
from hydra.demo import ControlRoom


def with_cluster(tmp_path, body, size=3):
    async def main():
        async with ClientSession(connector=TCPConnector(limit=0)) as http:
            cluster = Cluster(size, str(tmp_path), http)
            try:
                cluster.start_all()
                await cluster.wait_for_leader()
                await body(cluster, http)
            finally:
                cluster.kill_all()
    asyncio.run(asyncio.wait_for(main(), 90))


def test_operations(tmp_path):
    async def body(cluster, http):
        c = Client(cluster.addresses, http)
        key = "a/b?c=1#ü %"
        await c.write("put", key, value={"n": [1, None]})
        for node in cluster.names:  # followers answer reads too, and never stale
            assert await c.get(key, node=node) == {"n": [1, None]}
        assert (await c.write("cas", key, expect=0, value=1))["swapped"] is False
        assert (await c.write("append", "l", value="x"))["length"] == 1
        with pytest.raises(RequestError):
            await c.write("incr", "l")
        with pytest.raises(RequestError):
            await c.write("put", "big", value="x" * 20_000)
        await c.write("delete", key)
        assert await c.get(key) is None
    with_cluster(tmp_path, body)


def test_no_confirmed_write_is_lost_or_repeated(tmp_path):
    async def body(cluster, http):
        done = asyncio.Event()

        async def writer(i):
            c, n = Client(cluster.addresses, http), 0
            while not done.is_set():
                n += 1
                assert (await c.write("incr", f"k{i}"))["value"] == n
            return n
        writers = [asyncio.create_task(writer(i)) for i in range(8)]

        for _ in range(3):
            leader = await cluster.wait_for_leader()
            cluster.kill(leader)
            await asyncio.sleep(1)
            cluster.start(leader)
            await asyncio.sleep(0.5)
        await cluster.split([await cluster.wait_for_leader()])
        await asyncio.sleep(1.5)
        await cluster.split([])
        await asyncio.sleep(0.5)
        cluster.kill_all()
        await asyncio.sleep(0.3)
        cluster.start_all()
        await asyncio.sleep(1.5)

        done.set()
        counts = await asyncio.gather(*writers)
        reader = Client(cluster.addresses, http)
        assert [await reader.get(f"k{i}") for i in range(8)] == counts
        assert min(counts) > 10
    with_cluster(tmp_path, body)


def test_minority_refuses_instead_of_lying(tmp_path):
    async def body(cluster, http):
        c = Client(cluster.addresses, http)
        await c.write("put", "x", value=1)
        for n in cluster.names[:2]:
            cluster.kill(n)
        with pytest.raises(Unavailable):
            await c.write("put", "x", value=2, deadline=1.5)
        with pytest.raises(Unavailable):
            await c.get("x", deadline=1.5)
    with_cluster(tmp_path, body)


def test_changing_cluster_size_is_refused(tmp_path):
    Cluster(3, str(tmp_path), None)
    with pytest.raises(SystemExit):
        Cluster(5, str(tmp_path), None)


def test_only_the_host_controls_the_room(tmp_path):
    async def body(cluster, http):
        room = ControlRoom(cluster, http, "http://example/")
        watcher = asyncio.create_task(room.watch())
        async with TestClient(TestServer(room.app())) as web:
            async def act(action, token=None, **extra):
                headers = {"X-Host-Token": token} if token else {}
                return (await web.post("/api/act", json={"action": action, **extra}, headers=headers)).status
            assert await act("kill", node="n1") == 403
            assert await act("kill", "wrong", node="n1") == 403
            assert len(cluster.alive()) == 3
            assert await act("open_chaos", room.host_token, value=True) == 200
            assert await act("blackout") == 403
            assert await act("kill", node="nope") == 409
            await asyncio.sleep(2.1)  # audience attacks are rate limited
            assert await act("kill", node="n1") == 200
            assert await act("revive", node="n1") == 429
            assert cluster.alive() == ["n2", "n3"]

            assert (await web.post("/api/post", json={"name": "A", "text": " hi "})).status == 200
            assert (await web.post("/api/post", data=b"[]")).status == 400
            async with web.ws_connect("/ws") as ws:
                state = json.loads((await ws.receive(timeout=5)).data)
            assert room.host_token not in json.dumps(state)
        watcher.cancel()
        wall = await Client(cluster.addresses, http).get("wall")
        assert [(m["name"], m["text"]) for m in wall] == [("A", "hi")]
    with_cluster(tmp_path, body)
