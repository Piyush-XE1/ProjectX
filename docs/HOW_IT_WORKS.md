# How Hydra works

## The problem

One server dies and your data is gone. So you copy it to five. But now they can disagree: messages get lost, servers crash halfway, and a server that seems dead may only be slow. **Consensus** means getting them to agree anyway.

## The idea in five steps

1. **One leader.** Servers elect a leader, and all writes go through it. Each election starts a new numbered *term*. A server votes once per term and a win needs a majority, so a term can never have two leaders.
2. **A log.** The leader puts each write in a numbered list and sends it to the followers.
3. **A majority.** Once 3 of 5 servers have the write on disk, it is *committed*, and only then does the client hear "saved".
4. **Failure.** The leader sends heartbeats every 60 ms. If they stop for 400 to 800 ms, a follower asks for votes.
5. **Why nothing is lost.** Any two majorities of 5 servers share at least one server. So whoever wins an election got a vote from someone who has every committed write, and servers refuse to vote for a candidate whose log is behind their own.

Step 5 is the heart of it. If you remember one thing, remember that **majorities overlap**.

## A write, through the code

1. `client.py` sends `{client, seq, op, key}` to the leader.
2. `raft.py: propose()` adds it to the leader's log.
3. `replica.py: pump()` saves it with fsync, and only then sends it on. All writes that arrive together share one fsync, which is why 128 clients get about 11 times the throughput of one.
4. Followers check that the entry before it matches (`_on_append`), save it, and answer.
5. `_advance_commit()` sees a majority. `kv.py: apply()` changes the data, and the client gets its answer.

## Details worth showing off

- **Exactly once.** If the leader dies after saving but before answering, the client must retry, and the write could happen twice. Each request carries a sequence number, and a repeat gets the stored answer (`kv.py`).
- **Reads that are never stale.** An old leader cut off from the others might not know it was replaced. So before a read is answered, the leader confirms with a majority that it still leads (`read_index`). Followers can then answer from their own copy.
- **Pre-vote.** A server returning from a network split first asks whether it *could* win. Without that it would knock out a healthy leader (`_start_prevote`).
- **Snapshots.** The log would grow for ever, so old entries are replaced by a copy of the data. Servers that are far behind receive the copy.
- **Torn writes.** Power can fail halfway through a disk write. Each record has a checksum. A broken last record is dropped, because nobody was told it was saved. Damage in the middle makes the server refuse to start (`storage.py`).

## Demo script, three minutes

1. Put the control room on a projector. Everyone scans the code and posts on the wall.
2. "Your messages are on five servers. Which one should I kill?" Kill the one they pick.
3. Press **Kill the leader**. Watch the election. Point at *Last recovery* and the two zeros.
4. **Split the network.** The cut-off side stops accepting writes, and the majority carries on. Reconnect it and watch it catch up.
5. **Pull every plug.** Ask someone to post: it waits. **Restart all**: the wall is still there.
6. Turn on **Let audience attack**, set traffic to **Maximum**, and let them try to break it.

If they kill three of five, writes stop. That is correct, and a good moment to explain why: with no majority, the only alternatives are to stop or to risk losing data.

## Questions you will get

**Why 5 servers and not 4?** Four need a majority of 3, so they survive one failure, the same as three servers do. Five survive two.

**Is it CP or AP?** CP. During a split, the minority side refuses requests instead of giving wrong answers.

**Doesn't one leader limit the speed?** Yes. Real systems like CockroachDB and TiKV run many Raft groups, each owning part of the data. That is the natural next version.

**Who uses this for real?** etcd uses Raft, and Kubernetes keeps its state in etcd. CockroachDB, TiKV and Consul use it too.

**What if a write times out?** It may or may not have happened. Hydra says so, and retrying with the same sequence number is safe.

**How do you know it is correct?** Testing cannot prove it. But thousands of random disaster runs are checked automatically, and the checker catches bugs planted on purpose.

**Did you write this?** Answer honestly: it was built with an AI assistant. What impresses people is that you can explain it and change it, so do the exercises below first.

## Make it yours

1. Run `python -m hydra sim --seed 1`. Then change `quorum` in `raft.py` to `len(self.members) // 2`, run a few seeds, and explain the failure. Change it back.
2. Add a `max` operation to `kv.py` that keeps the larger of two numbers, with a test.
3. Change `election_ticks` in `raft.py` and measure recovery with `python -m hydra bench`. What goes wrong when it is too small?
4. Harder: let clients set a key that expires. Why can't `apply()` just look at the clock?
5. Hardest: sharding. Run several Raft groups and send each key to one of them by its hash.
