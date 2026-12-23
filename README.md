# Hydra

A replicated database you can attack from your phone. Kill its servers, split its network, pull every plug: confirmed writes survive.

![Control room with one server killed](docs/screenshot.png)

Hydra is a key-value store running on 3, 5 or 7 servers. They agree on every write using the [Raft](https://raft.github.io/raft.pdf) consensus algorithm, written from scratch in Python. As long as a majority is alive, it keeps working.

## Run it

Needs Python 3.10 or newer.

```bash
python -m venv .venv
```
```bash
source .venv/bin/activate    # Windows: .venv\Scripts\activate
```
```bash
pip install -r requirements.txt
```
```bash
python -m hydra
```

Open the control room link it prints. Everyone on the same Wi-Fi can scan the QR code to write on the wall, and to attack servers if you allow it. The servers are real processes, and "kill" is a real `SIGKILL`.

If phones cannot connect, the network probably blocks device-to-device traffic, as many college networks do. Use a phone hotspot, and allow Python through the firewall if Windows asks. Use `--host 127.0.0.1` to keep everything on your own machine. Only run the demo on networks you trust: it uses plain HTTP.

## Why believe it

**The database is audited while you attack it.** Each background writer owns a counter. After its Nth confirmed write, the database must answer exactly N. Less means a lost write, more means one applied twice. That is the score on screen.

**The consensus code runs in a simulator** that crashes nodes, splits the network, and loses, repeats and reorders messages, all from one random seed so any failure can be replayed. Every run is checked for [linearizability](https://jepsen.io/consistency/models/linearizable). 6,000 runs with 57,827 crashes and 23,193 network splits gave 0 violations.

```bash
python -m hydra sim --runs 500
```

**The simulator is tested too.** Six bugs are planted on purpose, such as skipping the disk write or voting twice. It has to catch every one (`tests/test_simulation.py`).

## Speed

Five servers sharing one Linux cloud machine, every write fsynced on a majority. Measure yours with `python -m hydra bench`.

| | clients | per second | median | p99 |
|---|---|---|---|---|
| write | 1 | 515 | 1.9 ms | 3.5 ms |
| write | 128 | 5,786 | 21.4 ms | 39.5 ms |
| read | 128 | 8,371 | 14.3 ms | 28.1 ms |

After killing the leader, writes were back in 466 ms (median of 8 kills, worst 661 ms).

## The code

| File | What it does |
|---|---|
| `hydra/raft.py` | Consensus: elections, replication, snapshots, safe reads. No I/O. |
| `hydra/storage.py` | Write-ahead log with checksums, atomic snapshots |
| `hydra/kv.py` | The data, and exactly-once handling of retries |
| `hydra/replica.py` | Joins those three in the only safe order |
| `hydra/node.py` | One server: network, clock, HTTP API |
| `hydra/client.py` | Finds the leader, retries safely |
| `hydra/sim.py` | Disaster simulator and linearizability checker |
| `hydra/demo.py`, `hydra/web/` | Control room |

[How it works, a demo script, and the questions people will ask](docs/HOW_IT_WORKS.md)

## Limits

- All data goes through one leader, so adding servers adds safety and not write speed. The next step is sharding: many Raft groups, each owning part of the keys.
- The server list is fixed when the cluster is created.
- Data must fit in memory.
- Raft handles servers that crash, not servers that lie.
- The servers have no login or encryption between them. The demo keeps them on 127.0.0.1.

## Tests

```bash
pip install -r requirements-dev.txt
```
```bash
pytest -n auto
```
