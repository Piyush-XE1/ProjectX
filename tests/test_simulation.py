"""Safety under random disasters, and proof that the simulator can catch bugs."""

import json

import pytest

from hydra.kv import KV
from hydra.raft import Raft
from hydra.sim import MemoryStorage, Op, Simulation, Violation, check_linearizable
from hydra.storage import FileStorage


@pytest.mark.parametrize("seed", range(150))
def test_survives_disasters(seed):
    Simulation(seed, nodes=[3, 5][seed % 2]).run()


@pytest.mark.parametrize("seed", range(10))
def test_survives_disasters_with_real_files(seed, tmp_path):
    Simulation(seed, storage_factory=lambda n: FileStorage(str(tmp_path / n), fsync=False)).run()


def test_same_seed_gives_same_run():
    a, b = Simulation(7), Simulation(7)
    assert a.run() == b.run()
    assert a.history == b.history


def test_disasters_really_happen():
    totals = {}
    for seed in range(20):
        for k, v in Simulation(seed).run().items():
            totals[k] = totals.get(k, 0) + v
    assert all(totals[k] > 10 for k in ("crashes", "partitions", "snapshots")), totals


# --- Deliberately broken versions. If the simulator passes these, it is useless.


class QuorumTooSmall(Raft):
    @property
    def quorum(self):
        return len(self.members) // 2


class VotesTwice(Raft):
    def _on_vote(self, m):
        self.vote = None
        super()._on_vote(m)


class IgnoresLogOnVote(Raft):
    def _log_is_current(self, m):
        return True


class ReadsWithoutAsking(Raft):
    def read_index(self, ctx):
        self.read_results.append((ctx, self.commit))
        return True


class AppliesRetriesTwice(KV):
    def apply(self, command):
        self.sessions.pop(command["client"], None)
        return super().apply(command)


class ForgetsEntries(MemoryStorage):
    """Like skipping fsync: claims to have saved entries but only kept the vote."""

    def save(self, ready):
        old = json.loads(self.state)
        super().save(ready)
        if ready.snapshot is None:
            new = json.loads(self.state)
            old[0:2] = new[0:2]
            self.state = json.dumps(old)


@pytest.mark.parametrize("options", [
    {"raft_class": QuorumTooSmall},
    {"raft_class": VotesTwice},
    {"raft_class": IgnoresLogOnVote},
    {"raft_class": ReadsWithoutAsking},
    {"kv_class": AppliesRetriesTwice},
    {"storage_factory": lambda n: ForgetsEntries()},
], ids=["small-quorum", "double-vote", "stale-candidate", "stale-read", "double-apply", "no-fsync"])
def test_simulator_catches_injected_bug(options):
    for seed in range(300):
        try:
            Simulation(seed, **options).run()
        except (Violation, AssertionError):
            return
    pytest.fail("no seed exposed this bug")


def test_checker_rejects_stale_read():
    put = Op("a", {"op": "put", "key": "x", "value": 1}, 0, 5, {"ok": True})
    stale = Op("b", {"op": "get", "key": "x"}, 6, 7, {"ok": True, "value": None})
    overlapping = Op("b", {"op": "get", "key": "x"}, 4, 7, {"ok": True, "value": None})
    with pytest.raises(Violation):
        check_linearizable([put, stale])
    check_linearizable([put, overlapping])
