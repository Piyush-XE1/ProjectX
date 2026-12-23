"""The Raft consensus algorithm, as a pure state machine.

There is no networking, disk, clock or thread in this file. The outside world
calls `tick()` and `step(message)`, and collects what must be saved to disk
(`ready()`) and what must be sent (`take_messages()`). Because of that the same
code runs in production (node.py) and inside a simulator that replays thousands
of random disasters deterministically (sim.py).

The one rule callers must respect: whatever `ready()` returns has to be durable
on disk BEFORE the messages are sent. replica.py is the only place that does it.

Paper: https://raft.github.io/raft.pdf. Section numbers below refer to it.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

FOLLOWER = "follower"
PRECANDIDATE = "precandidate"
CANDIDATE = "candidate"
LEADER = "leader"


@dataclass
class Snapshot:
    index: int
    term: int
    data: Any


@dataclass
class Persisted:
    """Everything a node must remember across a crash."""

    term: int = 0
    vote: str | None = None
    base_index: int = 0  # the log holds entries after this index
    base_term: int = 0
    entries: list = field(default_factory=list)  # [[term, data], ...]
    snapshot: Snapshot | None = None


@dataclass
class Ready:
    """State that changed and must reach the disk before messages go out."""

    term: int
    vote: str | None
    hard_changed: bool
    first_index: int  # entries replace everything from this index onwards
    entries: list
    snapshot: Snapshot | None  # set when the log was compacted or replaced
    log: "Log"


class Log:
    """A list of entries whose old prefix may have been thrown away."""

    def __init__(self, base_index=0, base_term=0, entries=()):
        self.base_index = base_index
        self.base_term = base_term
        self.entries = list(entries)

    @property
    def last_index(self) -> int:
        return self.base_index + len(self.entries)

    @property
    def last_term(self) -> int:
        return self.entries[-1][0] if self.entries else self.base_term

    def term(self, index: int) -> int | None:
        """Term of the entry at index, or None if we do not have it."""
        if index == self.base_index:
            return self.base_term
        if self.base_index < index <= self.last_index:
            return self.entries[index - self.base_index - 1][0]
        return None

    def slice(self, start: int, limit: int | None = None) -> list:
        i = start - self.base_index - 1
        return self.entries[i:] if limit is None else self.entries[i : i + limit]

    def truncate_from(self, index: int) -> None:
        del self.entries[index - self.base_index - 1 :]

    def drop_through(self, index: int) -> None:
        term = self.term(index)
        del self.entries[: index - self.base_index]
        self.base_index, self.base_term = index, term


class Progress:
    """What the leader knows about one follower."""

    __slots__ = ("match", "next", "sent_through", "sent_age", "active", "ack_seq")

    def __init__(self, next_index: int):
        self.match = 0  # highest entry known to be on the follower
        self.next = next_index  # next entry to send
        self.sent_through = None  # last index of the batch in flight, if any
        self.sent_age = 0
        self.active = False  # heard from since the last quorum check
        self.ack_seq = 0  # newest read round this follower confirmed


class Raft:
    def __init__(self, node_id, members, saved: Persisted, rng,
                 election_ticks=20, heartbeat_ticks=3, max_batch=512):
        self.id = node_id
        self.members = sorted(members)
        self.peers = [m for m in self.members if m != node_id]
        self.rng = rng
        self.election_ticks = election_ticks
        self.heartbeat_ticks = heartbeat_ticks
        self.max_batch = max_batch

        self.term = saved.term
        self.vote = saved.vote
        self.log = Log(saved.base_index, saved.base_term, saved.entries)
        self.snapshot = saved.snapshot
        # Everything inside a snapshot is committed by definition.
        self.commit = saved.snapshot.index if saved.snapshot else 0

        self.role = FOLLOWER
        self.leader: str | None = None
        self.votes: set[str] = set()
        self.progress: dict[str, Progress] = {}

        self.stable = self.log.last_index  # highest entry on our own disk
        self._dirty_from: int | None = None
        self._hard_dirty = False
        self._snapshot_dirty = False
        self._messages: list[dict] = []

        self.read_seq = 0
        self._reads: list[tuple[int, int, str, str]] = []  # seq, index, from, ctx
        self._early_reads: list[tuple[str, str]] = []
        self._send_read_round = False
        self.read_results: list[tuple[str, int]] = []  # ctx, index

        self._elapsed = 0
        self._heartbeat_elapsed = 0
        self._reset_timeout()

    # ---------------------------------------------------------------- basics

    @property
    def quorum(self) -> int:
        return len(self.members) // 2 + 1

    def _reset_timeout(self):
        # Random timeouts make it unlikely that two nodes campaign together (5.2).
        self._elapsed = 0
        self._timeout = self.election_ticks + self.rng.randrange(self.election_ticks)

    def _send(self, to, type_, **fields):
        self._messages.append(
            {"type": type_, "from": self.id, "to": to, "term": self.term, **fields})

    def _become_follower(self, term, leader=None):
        if term > self.term:
            self.term, self.vote = term, None
            self._hard_dirty = True
        self.role = FOLLOWER
        self.leader = leader
        self.progress = {}
        self._reads.clear()
        self._early_reads.clear()
        self._reset_timeout()

    # ------------------------------------------------------------- time

    def tick(self):
        self._elapsed += 1
        if self.role != LEADER:
            if self._elapsed >= self._timeout:
                self._start_prevote()
            return

        for p in self.progress.values():
            if p.sent_through is not None:
                p.sent_age += 1
                if p.sent_age > self.election_ticks // 2:
                    p.sent_through = None  # presumed lost: allow a resend
        self._heartbeat_elapsed += 1
        if self._heartbeat_elapsed >= self.heartbeat_ticks:
            self._broadcast_heartbeat()
        if self._elapsed >= self.election_ticks:
            # A leader that cannot reach a majority must stop calling itself one.
            self._elapsed = 0
            reachable = 1 + sum(p.active for p in self.progress.values())
            for p in self.progress.values():
                p.active = False
            if reachable < self.quorum:
                self._become_follower(self.term)

    # ------------------------------------------------------------- elections

    def _start_prevote(self):
        """Ask "would you vote for me?" before disturbing anyone.

        Without this, a node returning from a partition would come back with a
        huge term number and depose a perfectly healthy leader.
        """
        self.role = PRECANDIDATE
        self.leader = None
        self.votes = {self.id}
        self._reset_timeout()
        if len(self.votes) >= self.quorum:
            return self._start_election()
        for p in self.peers:
            self._send(p, "prevote", last_index=self.log.last_index,
                       last_term=self.log.last_term)

    def _start_election(self):
        self.role = CANDIDATE
        self.leader = None
        self.term += 1
        self.vote = self.id
        self._hard_dirty = True
        self.votes = {self.id}
        self._reset_timeout()
        if len(self.votes) >= self.quorum:
            return self._become_leader()
        for p in self.peers:
            self._send(p, "vote", last_index=self.log.last_index,
                       last_term=self.log.last_term)

    def _become_leader(self):
        self.role = LEADER
        self.leader = self.id
        self.progress = {p: Progress(self.log.last_index + 1) for p in self.peers}
        self._elapsed = 0
        # Entries from older terms only become committed once an entry from our
        # own term is (5.4.2), so start with an empty one.
        self._append([self.term, None])
        self._broadcast_heartbeat()

    def _log_is_current(self, m) -> bool:
        """Is the candidate's log at least as complete as ours? (5.4.1)"""
        return (m["last_term"], m["last_index"]) >= (self.log.last_term, self.log.last_index)

    # ------------------------------------------------------------- messages

    def step(self, m: dict):
        if m["term"] > self.term:
            self._become_follower(m["term"])
        elif m["term"] < self.term:
            if m["type"] in ("append", "snapshot", "vote", "prevote"):
                self._send(m["from"], "stale")  # carries our newer term
            return
        getattr(self, "_on_" + m["type"])(m)

    def _on_stale(self, m):
        pass  # the term check in step() already did the work

    def _on_prevote(self, m):
        hears_leader = self.role == LEADER or (
            self.leader is not None and self._elapsed < self.election_ticks)
        self._send(m["from"], "prevote_reply",
                   granted=not hears_leader and self._log_is_current(m))

    def _on_prevote_reply(self, m):
        if self.role == PRECANDIDATE and m["granted"]:
            self.votes.add(m["from"])
            if len(self.votes) >= self.quorum:
                self._start_election()

    def _on_vote(self, m):
        granted = self.vote in (None, m["from"]) and self._log_is_current(m)
        if granted:
            if self.vote is None:
                self.vote = m["from"]
                self._hard_dirty = True
            self._elapsed = 0
        self._send(m["from"], "vote_reply", granted=granted)

    def _on_vote_reply(self, m):
        if self.role == CANDIDATE and m["granted"]:
            self.votes.add(m["from"])
            if len(self.votes) >= self.quorum:
                self._become_leader()

    def _follow(self, leader):
        """A valid leader exists for our term: listen to it."""
        assert self.role != LEADER, "two leaders in one term"
        if self.role != FOLLOWER:
            self._become_follower(self.term, leader)
        self.leader = leader
        self._elapsed = 0

    def _on_append(self, m):
        self._follow(m["from"])
        prev, prev_term, entries = m["prev"], m["prev_term"], m["entries"]
        if prev < self.log.base_index:
            # The start of this batch is already compacted, hence committed and
            # identical here: skip that part.
            entries = entries[self.log.base_index - prev :]
            prev, prev_term = self.log.base_index, self.log.base_term

        ours = self.log.term(prev)
        if ours != prev_term:
            # We are missing entries or disagree. Tell the leader where to retry
            # from, skipping a whole term at a time instead of one entry.
            hint = self.log.last_index + 1
            if ours is not None:
                hint = prev
                while hint > self.log.base_index + 1 and self.log.term(hint - 1) == ours:
                    hint -= 1
            self._send(m["from"], "append_reply", ok=False, prev=m["prev"],
                       hint=hint, seq=m["seq"])
            return

        for i, entry in enumerate(entries):
            index = prev + 1 + i
            if index <= self.log.last_index:
                if self.log.term(index) == entry[0]:
                    continue
                assert index > self.commit, "tried to overwrite a committed entry"
                self.log.truncate_from(index)
                self.stable = min(self.stable, index - 1)
            self.log.entries.extend(entries[i:])
            self._mark_dirty(index)
            break

        match = prev + len(entries)
        self.commit = max(self.commit, min(m["commit"], match))
        self._send(m["from"], "append_reply", ok=True, match=match, seq=m["seq"])

    def _on_append_reply(self, m):
        if self.role != LEADER:
            return
        p = self.progress[m["from"]]
        p.active = True
        p.ack_seq = max(p.ack_seq, m["seq"])
        if m["ok"]:
            p.match = max(p.match, m["match"])
            p.next = max(p.next, p.match + 1)
            if p.sent_through is not None and p.match >= p.sent_through:
                p.sent_through = None
        elif m["prev"] == p.next - 1:  # otherwise it answers an outdated probe
            p.next = max(p.match + 1, min(m["hint"], p.next - 1))
            p.sent_through = None

    def _on_snapshot(self, m):
        self._follow(m["from"])
        if m["index"] > self.commit:
            if self.log.term(m["index"]) == m["last_term"]:
                self.log.drop_through(m["index"])  # keep the entries after it
            else:
                self.log = Log(m["index"], m["last_term"])
                self.stable = m["index"]
            self.snapshot = Snapshot(m["index"], m["last_term"], m["data"])
            self.commit = m["index"]
            self._snapshot_dirty = True
        self._send(m["from"], "append_reply", ok=True, match=self.commit, seq=m["seq"])

    # ------------------------------------------------------------- replication

    def _mark_dirty(self, index):
        self._dirty_from = index if self._dirty_from is None else min(self._dirty_from, index)

    def _append(self, entry) -> int:
        self.log.entries.append(entry)
        self._mark_dirty(self.log.last_index)
        return self.log.last_index

    def propose(self, data) -> tuple[int, int] | None:
        """Add a command to the log. Returns (index, term), or None if not leader."""
        if self.role != LEADER:
            return None
        return self._append([self.term, data]), self.term

    def _broadcast_heartbeat(self):
        self._heartbeat_elapsed = 0
        for peer, p in self.progress.items():
            prev = p.match if self.log.term(p.match) is not None else 0
            self._send(peer, "append", prev=prev, prev_term=self.log.term(prev) or 0,
                       entries=[], commit=self.commit, seq=self.read_seq)

    def _replicate(self):
        """Send new entries, one batch in flight per follower."""
        for peer, p in self.progress.items():
            if p.sent_through is not None or p.next > self.log.last_index:
                continue
            prev = p.next - 1
            prev_term = self.log.term(prev)
            if prev_term is None:  # those entries are gone: send the snapshot
                s = self.snapshot
                self._send(peer, "snapshot", index=s.index, last_term=s.term,
                           data=s.data, seq=self.read_seq)
                p.sent_through, p.sent_age = s.index, 0
                continue
            entries = self.log.slice(p.next, self.max_batch)
            self._send(peer, "append", prev=prev, prev_term=prev_term,
                       entries=entries, commit=self.commit, seq=self.read_seq)
            p.sent_through, p.sent_age = prev + len(entries), 0

    def _advance_commit(self):
        """Commit what a majority has on disk (5.3, 5.4.2)."""
        matches = sorted([self.stable] + [p.match for p in self.progress.values()], reverse=True)
        index = matches[self.quorum - 1]
        if index > self.commit and self.log.term(index) == self.term:
            self.commit = index

    # ------------------------------------------------------------- reads

    def read_index(self, ctx: str) -> bool:
        """Start a linearizable read without writing to the log (6.4 of the thesis).

        Later (ctx, index) shows up in read_results: once this node has applied
        `index`, its local data is fresh enough to answer. Works on any node, so
        followers can serve reads too.
        """
        if self.role == LEADER:
            self._register_read(self.id, ctx)
            return True
        if self.leader is None:
            return False
        self._send(self.leader, "read", ctx=ctx)
        return True

    def _on_read(self, m):
        if self.role == LEADER:
            self._register_read(m["from"], m["ctx"])

    def _on_read_reply(self, m):
        self.read_results.append((m["ctx"], m["index"]))

    def _register_read(self, origin, ctx):
        if self.log.term(self.commit) != self.term:
            # A brand-new leader does not yet know what is committed.
            self._early_reads.append((origin, ctx))
            return
        if not self._send_read_round:
            self.read_seq += 1
            self._send_read_round = True
        self._reads.append((self.read_seq, self.commit, origin, ctx))

    def _finish_reads(self):
        if self._early_reads and self.log.term(self.commit) == self.term:
            early, self._early_reads = self._early_reads, []
            for origin, ctx in early:
                self._register_read(origin, ctx)
        if self._send_read_round:
            self._send_read_round = False
            self._broadcast_heartbeat()
        if not self._reads:
            return
        # A majority answering round N proves we were still leader in round N.
        acks = sorted([self.read_seq] + [p.ack_seq for p in self.progress.values()], reverse=True)
        confirmed = acks[self.quorum - 1]
        waiting = []
        for read in self._reads:
            seq, index, origin, ctx = read
            if seq > confirmed:
                waiting.append(read)
            elif origin == self.id:
                self.read_results.append((ctx, index))
            else:
                self._send(origin, "read_reply", ctx=ctx, index=index)
        self._reads = waiting

    # ------------------------------------------------------------- output

    def compact(self, index: int, data, keep: int):
        """Replace the log up to `index` by a snapshot of the state there.

        The last `keep` entries stay, so slightly slow followers can catch up
        from the log instead of downloading the whole snapshot.
        """
        self.snapshot = Snapshot(index, self.log.term(index), data)
        cut = index - keep
        if cut > self.log.base_index:
            self.log.drop_through(cut)
        self._snapshot_dirty = True

    def ready(self) -> Ready | None:
        """What must be written to disk now, or None."""
        if not (self._hard_dirty or self._snapshot_dirty or self._dirty_from is not None):
            return None
        first = self.log.last_index + 1
        if self._dirty_from is not None:
            first = max(self._dirty_from, self.log.base_index + 1)
        return Ready(self.term, self.vote, self._hard_dirty, first, self.log.slice(first),
                     self.snapshot if self._snapshot_dirty else None, self.log)

    def persisted(self):
        """The last ready() is safely on disk."""
        self._hard_dirty = self._snapshot_dirty = False
        self._dirty_from = None
        self.stable = self.log.last_index

    def advance(self):
        """Do leader work that depends on what is on disk."""
        if self.role == LEADER:
            self._advance_commit()
            self._replicate()
            self._finish_reads()

    def take_messages(self) -> list[dict]:
        out, self._messages = self._messages, []
        return out
