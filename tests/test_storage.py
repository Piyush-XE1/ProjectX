import os

import pytest

from hydra.raft import Log, Ready, Snapshot
from hydra.storage import CorruptLog, FileStorage


def ready(log, first=None, term=3, vote="n1", snapshot=None):
    first = first or log.last_index + 1
    return Ready(term, vote, True, first, log.slice(first), snapshot, log)


def saved(path, batches=3):
    s = FileStorage(str(path))
    s.load()
    log = Log()
    for i in range(batches):
        log.entries.append([1, {"n": i}])
        s.save(ready(log, i + 1))
    s.close()
    return log


def test_everything_saved_comes_back(tmp_path):
    log = saved(tmp_path)
    state = FileStorage(str(tmp_path)).load()
    assert (state.term, state.vote, state.entries) == (3, "n1", log.entries)


def test_conflicting_entries_are_replaced(tmp_path):
    saved(tmp_path)
    s = FileStorage(str(tmp_path))
    s.load()
    s.save(ready(Log(entries=[[1, {"n": 0}], [2, "new"]]), 2))
    s.close()
    assert FileStorage(str(tmp_path)).load().entries == [[1, {"n": 0}], [2, "new"]]


def test_power_cut_at_every_possible_byte(tmp_path):
    """Whatever prefix of the file reached the disk, we recover a clean prefix."""
    log = saved(tmp_path / "full")
    raw = (tmp_path / "full" / "wal.log").read_bytes()
    lengths = set()
    for cut in range(len(raw) + 1):
        d = tmp_path / f"cut{cut}"
        d.mkdir()
        (d / "wal.log").write_bytes(raw[:cut])
        s = FileStorage(str(d), fsync=False)
        entries = s.load().entries
        s.close()
        assert entries == log.entries[: len(entries)]
        lengths.add(len(entries))
    assert lengths == {0, 1, 2, 3}


def test_damage_in_the_middle_is_refused(tmp_path):
    saved(tmp_path)
    wal = tmp_path / "wal.log"
    raw = bytearray(wal.read_bytes())
    raw[12] ^= 0xFF
    wal.write_bytes(raw)
    with pytest.raises(CorruptLog):
        FileStorage(str(tmp_path)).load()


def test_snapshot_and_compacted_log(tmp_path):
    s = FileStorage(str(tmp_path))
    s.load()
    log = Log(8, 2, [[2, "i9"], [3, "i10"], [3, "i11"]])
    s.save(ready(log, snapshot=Snapshot(10, 3, {"data": 1})))
    s.close()
    state = FileStorage(str(tmp_path)).load()
    assert (state.base_index, state.base_term, state.entries) == (8, 2, log.entries)
    assert state.snapshot == Snapshot(10, 3, {"data": 1})


def test_crash_between_snapshot_and_log_rewrite(tmp_path):
    saved(tmp_path)
    old_wal = (tmp_path / "wal.log").read_bytes()
    s = FileStorage(str(tmp_path))
    s.load()
    s.save(ready(Log(50, 3), snapshot=Snapshot(50, 3, {})))
    s.close()
    (tmp_path / "wal.log").write_bytes(old_wal)
    state = FileStorage(str(tmp_path)).load()
    assert (state.base_index, state.base_term, state.entries) == (50, 3, [])


def test_leftover_temp_file_is_harmless(tmp_path):
    log = saved(tmp_path)
    with open(os.path.join(tmp_path, "wal.log.tmp"), "wb") as f:
        f.write(b"garbage")
    assert FileStorage(str(tmp_path)).load().entries == log.entries
