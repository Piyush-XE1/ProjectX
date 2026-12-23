"""Command line: python -m hydra [demo | sim | bench | node]"""

import argparse
import asyncio
import sys
import time


def simulate(args):
    from .sim import Simulation, Violation
    seeds = [args.seed] if args.seed is not None else range(args.runs)
    totals, start = {}, time.monotonic()
    for i, seed in enumerate(seeds, 1):
        try:
            stats = Simulation(seed, nodes=args.nodes).run()
        except (Violation, AssertionError) as e:
            sys.exit(f"\nseed {seed} broke the database: {e}\n"
                     f"replay: python -m hydra sim --nodes {args.nodes} --seed {seed}")
        for k, v in stats.items():
            totals[k] = totals.get(k, 0) + v
        print(f"\r{i} runs, {totals['crashes']} crashes, {totals['partitions']} network splits, "
              f"{totals['messages']} messages, 0 violations", end="", flush=True)
    print(f"\ndone in {time.monotonic() - start:.1f}s")


def cluster_size(text):
    size = int(text)
    if size not in (3, 5, 7):
        raise argparse.ArgumentTypeError("choose 3, 5 or 7")
    return size


def main():
    parser = argparse.ArgumentParser(prog="hydra", description=__doc__)
    commands = parser.add_subparsers(dest="command")

    p = commands.add_parser("demo", help="run a cluster with the live control room")
    p.add_argument("--nodes", type=cluster_size, default=5)
    p.add_argument("--host", default="0.0.0.0", help="127.0.0.1 keeps it off your Wi-Fi")
    p.add_argument("--port", type=int, default=8000)
    p.add_argument("--data", default="hydra-data")

    p = commands.add_parser("sim", help="random disasters in a deterministic simulator")
    p.add_argument("--runs", type=int, default=500)
    p.add_argument("--seed", type=int)
    p.add_argument("--nodes", type=cluster_size, default=5)

    p = commands.add_parser("bench", help="measure speed and recovery time")
    p.add_argument("--nodes", type=cluster_size, default=5)
    p.add_argument("--seconds", type=float, default=4)
    p.add_argument("--kills", type=int, default=10)

    p = commands.add_parser("node", help="run a single server")
    p.add_argument("--id", required=True)
    p.add_argument("--cluster", required=True, help="n1=http://host:port,n2=...")
    p.add_argument("--data", required=True)
    p.add_argument("--block", default="", help=argparse.SUPPRESS)
    p.add_argument("--exit-with-parent", action="store_true", help=argparse.SUPPRESS)

    args = parser.parse_args(sys.argv[1:] or ["demo"])
    try:
        if args.command == "sim":
            simulate(args)
        elif args.command == "node":
            from .node import main as node
            node(args)
        else:
            from . import bench, demo
            asyncio.run({"demo": demo, "bench": bench}[args.command].run(args))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
