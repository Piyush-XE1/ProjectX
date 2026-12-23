"""Crash-safe storage: a write-ahead log plus a snapshot file.

wal.log is a sequence of records: 4-byte length, 4-byte CRC32, JSON payload.
    ["base", index, term]        where the log starts
    ["hard", term, vote]         current term and who we voted for
    ["entries", index, [...]]    replace the log from index onwards
snapshot.json is replaced atomically (write a new file, fsync, rename).
"""

from __future__ import annotations

import json
import os
import struct
import zlib

from .raft import Log, Persisted, Ready, Snapshot

HEADER = struct.Struct("<II")


class CorruptLog(Exception):
    pass


def encode(record) -> bytes:
    payload = json.dumps(record, separators=(",", ":")).encode()
    return HEADER.pack(len(payload), zlib.crc32(payload)) + payload


def _read_record(raw: bytes, pos: int):
    """Returns (record, next position), or None if there is no valid record."""
    if pos + HEADER.size > len(raw):
        return None
    size, crc = HEADER.unpack_from(raw, pos)
    end = pos + HEADER.size + size
    payload = raw[pos + HEADER.size : end]
    if size == 0 or end > len(raw) or zlib.crc32(payload) != crc:
        return None
    return json.loads(payload), end


class FileStorage:
    def __init__(self, directory: str, fsync: bool = True):
        self.dir = directory
        self.fsync = fsync
        self.wal_path = os.path.join(directory, "wal.log")
        self.snapshot_path = os.path.join(directory, "snapshot.json")
        self.wal = None
        os.makedirs(directory, exist_ok=True)

    def load(self) -> Persisted:
        state = Persisted()
        if os.path.exists(self.snapshot_path):
            with open(self.snapshot_path, "rb") as f:
                record = _read_record(f.read(), 0)
            if record is None:
                raise CorruptLog(f"{self.snapshot_path} is damaged")
            state.snapshot = Snapshot(*record[0])

        raw = b""
        if os.path.exists(self.wal_path):
            with open(self.wal_path, "rb") as f:
                raw = f.read()
        pos = 0
        log = Log()
        while (found := _read_record(raw, pos)) is not None:
            record, pos = found
            if record[0] == "base":
                log = Log(record[1], record[2])
            elif record[0] == "hard":
                state.term, state.vote = record[1], record[2]
            else:
                index = record[1]
                if not log.base_index < index <= log.last_index + 1:
                    raise CorruptLog(f"{self.wal_path} has a gap before entry {index}")
                log.truncate_from(index)
                log.entries.extend(record[2])
        if pos < len(raw):
            self._check_torn_tail(raw, pos)

        snap = state.snapshot
        if snap and log.term(snap.index) != snap.term:
            # We crashed after saving a received snapshot but before rewriting
            # the log, so the old log no longer connects to it.
            log = Log(snap.index, snap.term)
        state.base_index, state.base_term, state.entries = log.base_index, log.base_term, log.entries

        self._rewrite(state.term, state.vote, log)
        return state

    def _check_torn_tail(self, raw: bytes, pos: int) -> None:
        """A half-written last record is normal after a crash and was never
        acknowledged. Damage followed by good records is not: dropping it could
        forget a promise we made to other nodes, so refuse to start instead."""
        if pos + HEADER.size <= len(raw):
            size, _ = HEADER.unpack_from(raw, pos)
            if _read_record(raw, pos + HEADER.size + size) is not None:
                raise CorruptLog(f"{self.wal_path} is damaged at byte {pos}")

    def save(self, ready: Ready) -> None:
        """Make a Ready durable. Returns only once it is on disk."""
        if ready.snapshot is not None:
            s = ready.snapshot
            self._replace(self.snapshot_path, encode([s.index, s.term, s.data]))
            self._rewrite(ready.term, ready.vote, ready.log)
            return
        out = b""
        if ready.hard_changed:
            out += encode(["hard", ready.term, ready.vote])
        if ready.entries:
            out += encode(["entries", ready.first_index, ready.entries])
        self.wal.write(out)
        self._sync(self.wal)

    def close(self) -> None:
        if self.wal:
            self.wal.close()
            self.wal = None

    def _rewrite(self, term, vote, log: Log) -> None:
        self.close()  # Windows cannot replace an open file
        out = encode(["base", log.base_index, log.base_term]) + encode(["hard", term, vote])
        if log.entries:
            out += encode(["entries", log.base_index + 1, log.entries])
        self._replace(self.wal_path, out)
        self.wal = open(self.wal_path, "ab")

    def _replace(self, path: str, content: bytes) -> None:
        tmp = path + ".tmp"
        with open(tmp, "wb") as f:
            f.write(content)
            self._sync(f)
        os.replace(tmp, path)
        if self.fsync and os.name == "posix":
            fd = os.open(self.dir, os.O_RDONLY)  # make the rename itself durable
            try:
                os.fsync(fd)
            finally:
                os.close(fd)

    def _sync(self, f) -> None:
        # If this raises, the node must die: after a failed fsync nobody knows
        # what is on disk. node.py lets the exception end the process.
        f.flush()
        if self.fsync:
            os.fsync(f.fileno())
