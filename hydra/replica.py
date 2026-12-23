"""One database node without its network: Raft + disk + key-value store.

Used unchanged by the real server (node.py) and by the simulator (sim.py).
"""

from __future__ import annotations

from typing import Callable

from .kv import KV, error
from .raft import LEADER, Raft

READ_TIMEOUT_TICKS = 100


class Replica:
    def __init__(self, node_id, members, storage, rng,
                 compact_every=2000, keep=500, raft_class=Raft, kv_class=KV, **raft_options):
        self.storage = storage
        self.raft = raft_class(node_id, members, storage.load(), rng, **raft_options)
        self.kv = kv_class()
        self.applied = 0
        self.compact_every = compact_every
        self.keep = keep
        self._load_snapshot()

        self._ticks = 0
        self._incarnation = f"{node_id}-{rng.getrandbits(48):x}"
        self._read_count = 0
        self._writes: dict[int, tuple[int, Callable]] = {}  # index -> term, callback
        self._reads: dict[str, tuple[int, str, Callable]] = {}  # ctx -> deadline, key, callback
        self._reads_waiting: list[tuple[int, str, Callable]] = []  # index, key, callback
        self.on_apply = None  # observer used by the simulator

    # --------------------------------------------------------------- requests

    def write(self, command: dict, callback: Callable[[dict], None]) -> None:
        proposed = self.raft.propose(command)
        if proposed is None:
            return callback(self._not_leader())
        index, term = proposed
        self._writes[index] = (term, callback)

    def read(self, key: str, callback: Callable[[dict], None]) -> None:
        self._read_count += 1
        ctx = f"{self._incarnation}-{self._read_count}"
        if not self.raft.read_index(ctx):
            return callback(self._not_leader())
        self._reads[ctx] = (self._ticks + READ_TIMEOUT_TICKS, key, callback)

    def _not_leader(self) -> dict:
        return {**error("not_leader", "this node is not the leader"), "leader": self.raft.leader}

    # --------------------------------------------------------------- driving

    def tick(self) -> None:
        self._ticks += 1
        self.raft.tick()
        for ctx in [c for c, r in self._reads.items() if r[0] <= self._ticks]:
            self._reads.pop(ctx)[2](error("timeout", "could not confirm the read"))

    def step(self, message: dict) -> None:
        self.raft.step(message)

    def pump(self) -> list[dict]:
        """Save, then commit, then apply, then return the messages to send.

        The order is the whole point: nothing leaves this node before the state
        it promises is on disk.
        """
        raft = self.raft
        if (ready := raft.ready()) is not None:
            self.storage.save(ready)
            raft.persisted()
        raft.advance()
        self._apply_committed()
        self._answer_reads()
        if raft.role != LEADER and self._writes:
            # These may or may not survive under the next leader. Say so; the
            # client retries with the same sequence number, which is safe.
            pending, self._writes = self._writes, {}
            for _, callback in pending.values():
                callback(self._not_leader())
        if self.applied - (raft.snapshot.index if raft.snapshot else 0) >= self.compact_every:
            raft.compact(self.applied, self.kv.dump(), self.keep)
            self.storage.save(raft.ready())
            raft.persisted()
        return raft.take_messages()

    def _load_snapshot(self) -> None:
        snap = self.raft.snapshot
        if snap and snap.index > self.applied:
            self.kv.load(snap.data)
            self.applied = snap.index

    def _apply_committed(self) -> None:
        self._load_snapshot()
        raft = self.raft
        if self.applied >= raft.commit:
            return
        start = self.applied + 1
        for term, command in raft.log.slice(start, raft.commit - self.applied):
            self.applied += 1
            result = self.kv.apply(command) if command is not None else None
            if self.on_apply:
                self.on_apply(self.applied, term, command)
            waiting = self._writes.pop(self.applied, None)
            if waiting:
                proposed_term, callback = waiting
                callback(result if proposed_term == term else self._not_leader())

    def _answer_reads(self) -> None:
        for ctx, index in self.raft.read_results:
            if ctx in self._reads:
                _, key, callback = self._reads.pop(ctx)
                self._reads_waiting.append((index, key, callback))
        self.raft.read_results.clear()
        still = []
        for index, key, callback in self._reads_waiting:
            if self.applied >= index:
                callback({"ok": True, "value": self.kv.data.get(key)})
            else:
                still.append((index, key, callback))
        self._reads_waiting = still
