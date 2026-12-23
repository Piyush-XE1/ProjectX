"""Deterministic disaster simulator.

Runs a whole cluster inside one thread with fake time and a fake network that
loses, delays, duplicates and reorders messages, while nodes crash and the
network splits. Every random choice comes from one seed, so any failure can be
replayed exactly:  python -m hydra sim --seed 1234

After each run it checks:
  1. never two leaders in the same term
  2. every node applies the same command at the same position
  3. what clients saw is linearizable: indistinguishable from one single,
     never-failing machine answering requests one at a time
  4. once the disasters stop, every request finishes and all nodes agree
"""

from __future__ import annotations

import heapq
import json
import random
from dataclasses import dataclass

from .raft import LEADER, Persisted, Snapshot
from .replica import Replica


class Violation(Exception):
    """The database broke one of its promises."""


class MemoryStorage:
    """A disk that survives simulated crashes."""

    def __init__(self):
        self.state = json.dumps([0, None, 0, 0, [], None])

    def load(self) -> Persisted:
        *rest, snap = json.loads(self.state)
        return Persisted(*rest, snapshot=Snapshot(*snap) if snap else None)

    def save(self, ready) -> None:
        *_, old_snap = json.loads(self.state)
        s = ready.snapshot
        self.state = json.dumps([
            ready.term, ready.vote, ready.log.base_index, ready.log.base_term,
            ready.log.entries, [s.index, s.term, s.data] if s else old_snap])

    def close(self) -> None:
        pass


@dataclass
class Op:
    client: str
    command: dict
    invoked: int
    returned: int = -1
    result: dict | None = None


class SimClient:
    """Sends one request at a time and retries until it gets an answer."""

    def __init__(self, sim, name, ops):
        self.sim, self.name, self.left = sim, name, ops
        self.seq = 0
        self.op: Op | None = None
        self.attempt = 0
        self.deadline = 0

    def step(self):
        sim, rng = self.sim, self.sim.rng
        if self.op is None:
            if self.left == 0 or rng.random() < 0.7:
                return
            self.left -= 1
            self.seq += 1
            self.op = Op(self.name, self._random_command(), sim.now)
            sim.history.append(self.op)
            self._try()
        elif sim.now >= self.deadline:
            self._try()

    def _random_command(self):
        rng = self.sim.rng
        c = {"client": self.name, "seq": self.seq, "key": rng.choice("xy"),
             "op": rng.choice(["get", "get", "put", "incr", "incr", "cas"])}
        if c["op"] == "put":
            c["value"] = rng.randrange(5)
        elif c["op"] == "cas":
            c["expect"], c["value"] = rng.randrange(5), rng.randrange(5)
        return c

    def _try(self):
        sim = self.sim
        self.attempt += 1
        self.deadline = sim.now + 60
        attempt, op = self.attempt, self.op
        alive = list(sim.nodes)
        if not alive:
            return
        leaders = [n for n in alive if sim.nodes[n].raft.role == LEADER]
        target = sim.rng.choice(leaders if leaders and sim.rng.random() < 0.7 else alive)

        def reply(result):
            # Replies travel over the same unreliable network. A late reply to
            # an earlier attempt is ignored, like a closed connection.
            if sim.rng.random() < sim.loss or attempt != self.attempt or self.op is not op:
                return
            if result["ok"]:
                op.returned, op.result = sim.now, result
                self.op = None
            else:
                self.deadline = sim.now + sim.rng.randrange(1, 10)

        if op.command["op"] == "get":
            sim.nodes[target].read(op.command["key"], reply)
        else:
            sim.nodes[target].write(op.command, reply)


class Simulation:
    def __init__(self, seed, nodes=5, clients=4, ops=25, storage_factory=None, **replica_options):
        self.rng = random.Random(seed)
        self.names = [f"n{i + 1}" for i in range(nodes)]
        make = storage_factory or (lambda name: MemoryStorage())
        self.storages = {n: make(n) for n in self.names}
        # Snapshot constantly so that code path is tested too.
        self.options = {"compact_every": 20, "keep": 5, "max_batch": 8, **replica_options}
        self.nodes: dict[str, Replica] = {}
        self.now = 0
        self.network: list = []  # heap of (due, id, target, message)
        self.message_id = 0
        self.groups = {n: 0 for n in self.names}
        self.loss = self.rng.choice([0.0, 0.02, 0.1])
        self.duplicate = self.rng.choice([0.0, 0.05])
        self.max_delay = self.rng.choice([2, 5, 15])
        self.history: list[Op] = []
        self.leaders: dict[int, str] = {}
        self.applied: dict[int, str] = {}
        self.stats = {"crashes": 0, "partitions": 0, "messages": 0, "snapshots": 0}
        for n in self.names:
            self.start(n)
        self.clients = [SimClient(self, f"c{i}", ops) for i in range(clients)]

    # ------------------------------------------------------------ disasters

    def start(self, name):
        node = Replica(name, self.names, self.storages[name],
                       random.Random(self.rng.getrandbits(64)), **self.options)
        node.on_apply = self._check_applied
        self.nodes[name] = node

    def crash(self, name):
        """Memory is gone; only what was saved survives."""
        del self.nodes[name]
        self.storages[name].close()
        self.stats["crashes"] += 1

    def _disaster(self):
        rng = self.rng
        roll = rng.random()
        if roll < 0.006 and self.nodes:
            leaders = [n for n, r in self.nodes.items() if r.raft.role == LEADER]
            pick = leaders if leaders and rng.random() < 0.5 else list(self.nodes)
            self.crash(rng.choice(pick))
        elif roll < 0.016:
            down = [n for n in self.names if n not in self.nodes]
            if down:
                self.start(rng.choice(down))
        elif roll < 0.019:
            self.groups = {n: rng.randrange(2) for n in self.names}
            self.stats["partitions"] += 1
        elif roll < 0.026:
            self.groups = {n: 0 for n in self.names}

    # ------------------------------------------------------------ running

    def _send(self, messages):
        for m in messages:
            self.stats["messages"] += 1
            self.stats["snapshots"] += m["type"] == "snapshot"
            wire = json.dumps(m)  # what JSON cannot carry must not work here either
            for _ in range(2 if self.rng.random() < self.duplicate else 1):
                if self.rng.random() < self.loss:
                    continue
                self.message_id += 1
                due = self.now + self.rng.randint(1, self.max_delay)
                heapq.heappush(self.network, (due, self.message_id, m["to"], wire))

    def step(self, disasters=True):
        self.now += 1
        if disasters:
            self._disaster()
        for node in self.nodes.values():
            if not disasters or self.rng.random() > 0.05:  # clocks run unevenly
                node.tick()
        while self.network and self.network[0][0] <= self.now:
            _, _, target, wire = heapq.heappop(self.network)
            m = json.loads(wire)
            if target in self.nodes and self.groups[m["from"]] == self.groups[target]:
                self.nodes[target].step(m)
        for client in self.clients:
            client.step()
        for name in list(self.nodes):
            messages = self.nodes[name].pump()
            if disasters and self.rng.random() < 0.0005:
                self.crash(name)  # power cut after the disk write, before the send
                continue
            self._send(messages)
        self._check_leaders()

    def run(self, disaster_ticks=3000, recovery_ticks=6000):
        while self.now < disaster_ticks and not self._clients_done():
            self.step()
        self.loss = self.duplicate = 0.0
        self.max_delay = 2
        self.groups = {n: 0 for n in self.names}
        for n in self.names:
            if n not in self.nodes:
                self.start(n)
        end = self.now + recovery_ticks
        while not (self._clients_done() and self._converged()):
            if self.now > end:
                raise Violation("cluster did not recover after the disasters stopped")
            self.step(disasters=False)
        for storage in self.storages.values():
            storage.close()
        states = {json.dumps(r.kv.dump(), sort_keys=True) for r in self.nodes.values()}
        if len(states) != 1:
            raise Violation("nodes ended up with different data")
        check_linearizable(self.history)
        return self.stats

    def _clients_done(self):
        return all(c.left == 0 and c.op is None for c in self.clients)

    def _converged(self):
        return (len({r.applied for r in self.nodes.values()}) == 1
                and any(r.raft.role == LEADER and r.applied == r.raft.log.last_index
                        for r in self.nodes.values()))

    # ------------------------------------------------------------ checks

    def _check_leaders(self):
        for name, r in self.nodes.items():
            if r.raft.role == LEADER and self.leaders.setdefault(r.raft.term, name) != name:
                raise Violation(f"two leaders in term {r.raft.term}")

    def _check_applied(self, index, term, command):
        entry = json.dumps([term, command])
        if self.applied.setdefault(index, entry) != entry:
            raise Violation(f"nodes disagree about entry {index}")


# ---------------------------------------------------------------- linearizability


def model(value, op: Op):
    """What a perfect single machine would do. Returns (new value, was the result right)."""
    c, r = op.command, op.result
    if c["op"] == "get":
        return value, r["value"] == value
    if c["op"] == "put":
        return c["value"], True
    if c["op"] == "incr":
        return (value or 0) + 1, r["value"] == (value or 0) + 1
    if value == c["expect"]:
        return c["value"], r["swapped"]
    return value, not r["swapped"] and r["value"] == value


def check_linearizable(history: list[Op]) -> None:
    """Search for an order of the operations that explains every answer.

    An operation may only be placed before another if it did not start after the
    other one finished. (Wing & Gong's algorithm with memoization, per key.)
    """
    for key in sorted({op.command["key"] for op in history}):
        ops = sorted((o for o in history if o.command["key"] == key), key=lambda o: o.invoked)
        everything = (1 << len(ops)) - 1
        seen = set()
        stack = [(0, None)]  # (set of placed operations, value)
        while stack:
            placed, value = stack.pop()
            if placed == everything:
                break
            if (placed, value) in seen:
                continue
            seen.add((placed, value))
            earliest_return = float("inf")
            for i, op in enumerate(ops):
                if placed >> i & 1:
                    continue
                if op.invoked > earliest_return:
                    break  # everything later started after an unplaced one ended
                earliest_return = min(earliest_return, op.returned)
                new_value, correct = model(value, op)
                if correct:
                    stack.append((placed | 1 << i, new_value))
        else:
            raise Violation(f"history of key {key!r} is not linearizable")
