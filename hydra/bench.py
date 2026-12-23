"""Measures the real cluster: throughput, latency, and recovery after a kill."""

from __future__ import annotations

import asyncio
import statistics
import tempfile
import time

from aiohttp import ClientSession, TCPConnector

from .client import Client
from .cluster import Cluster


def percentile(values, p):
    values = sorted(values)
    return values[min(len(values) - 1, int(len(values) * p))]


async def load(cluster, http, clients, seconds, operation):
    times = []
    end = time.monotonic() + seconds

    async def worker(i):
        client = Client(cluster.addresses, http)
        while time.monotonic() < end:
            start = time.monotonic()
            await operation(client, i)
            times.append(time.monotonic() - start)
    start = time.monotonic()
    await asyncio.gather(*(worker(i) for i in range(clients)))
    return len(times) / (time.monotonic() - start), times


async def run(args):
    async with ClientSession(connector=TCPConnector(limit=0)) as http:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as data:
            cluster = Cluster(args.nodes, data, http)
            try:
                cluster.start_all()
                await cluster.wait_for_leader()
                print(f"{args.nodes} servers on this machine, every write fsynced on a majority\n")
                print(f"{'':8}{'clients':>8}{'ops/s':>9}{'median':>10}{'p99':>10}")
                for label, op in (("write", lambda c, i: c.write("incr", f"k{i}")),
                                  ("read", lambda c, i: c.get(f"k{i}"))):
                    for clients in (1, 16, 128):
                        rate, t = await load(cluster, http, clients, args.seconds, op)
                        print(f"{label:8}{clients:>8}{rate:>9.0f}{statistics.median(t) * 1000:>8.1f}ms"
                              f"{percentile(t, 0.99) * 1000:>8.1f}ms", flush=True)

                downtime = []
                client = Client(cluster.addresses, http)
                for _ in range(args.kills):
                    leader = await cluster.wait_for_leader()
                    await client.write("incr", "failover")
                    start = time.monotonic()
                    cluster.kill(leader)
                    await client.write("incr", "failover")
                    downtime.append((time.monotonic() - start) * 1000)
                    cluster.start(leader)
                    await asyncio.sleep(1.5)
                value = await client.get("failover")
                print(f"\nleader killed {args.kills} times: writes back after "
                      f"{statistics.median(downtime):.0f}ms median, {max(downtime):.0f}ms worst")
                print(f"confirmed writes {args.kills * 2}, found in database {value}")
            finally:
                cluster.kill_all()
