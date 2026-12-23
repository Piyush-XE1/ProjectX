"""The database itself: a dictionary driven by the replicated log.

Every node applies the same commands in the same order, so every node ends up
with the same data. That only holds if apply() is deterministic: no clocks, no
randomness, no iteration over sets.
"""

from __future__ import annotations

from collections import OrderedDict

MAX_SESSIONS = 10_000


def error(code: str, message: str) -> dict:
    return {"ok": False, "error": code, "message": message}


class KV:
    def __init__(self):
        self.data: dict = {}
        # client id -> [last sequence number, its result]. A client that never
        # heard back retries with the same number and gets the stored result, so
        # a retry can never apply the same write twice.
        self.sessions: OrderedDict[str, list] = OrderedDict()

    def apply(self, command: dict) -> dict:
        client, seq = command["client"], command["seq"]
        last = self.sessions.get(client)
        if last is not None:
            if seq == last[0]:
                return last[1]
            if seq < last[0]:
                return error("stale_request", "a newer request from this client was applied")
        result = self._execute(command)
        self.sessions[client] = [seq, result]
        self.sessions.move_to_end(client)
        if len(self.sessions) > MAX_SESSIONS:
            self.sessions.popitem(last=False)
        return result

    def _execute(self, c: dict) -> dict:
        op, key = c["op"], c["key"]
        current = self.data.get(key)
        if op == "put":
            self.data[key] = c["value"]
            return {"ok": True}
        if op == "delete":
            return {"ok": True, "existed": self.data.pop(key, None) is not None}
        if op == "cas":
            if current != c["expect"]:
                return {"ok": True, "swapped": False, "value": current}
            self.data[key] = c["value"]
            return {"ok": True, "swapped": True, "value": c["value"]}
        if op == "incr":
            if current is None:
                current = 0
            if isinstance(current, bool) or not isinstance(current, int):
                return error("wrong_type", "incr needs a number")
            self.data[key] = current + c.get("by", 1)
            return {"ok": True, "value": self.data[key]}
        if op == "append":
            if current is None:
                current = []
            if not isinstance(current, list):
                return error("wrong_type", "append needs a list")
            self.data[key] = (current + [c["value"]])[-c.get("max", 1000):]
            return {"ok": True, "length": len(self.data[key])}
        return error("bad_request", f"unknown op {op!r}")

    def dump(self) -> dict:
        # Values are replaced, never modified in place, so shallow copies suffice.
        return {"data": dict(self.data), "sessions": [[k, *v] for k, v in self.sessions.items()]}

    def load(self, state: dict) -> None:
        self.data = dict(state["data"])
        self.sessions = OrderedDict((k, [seq, result]) for k, seq, result in state["sessions"])


def validate(c) -> str | None:
    """Check a client command before it enters the log. Returns a problem or None."""
    if not isinstance(c, dict):
        return "expected a JSON object"
    if not isinstance(c.get("client"), str) or not 0 < len(c["client"]) <= 64:
        return "client must be a short string"
    if type(c.get("seq")) is not int or c["seq"] < 1:
        return "seq must be a positive integer"
    if not isinstance(c.get("key"), str) or not 0 < len(c["key"]) <= 256:
        return "key must be a string of 1 to 256 characters"
    op = c.get("op")
    if op not in ("put", "delete", "cas", "incr", "append"):
        return "op must be put, delete, cas, incr or append"
    if op in ("put", "cas", "append") and "value" not in c:
        return f"{op} needs a value"
    if op == "cas" and "expect" not in c:
        return "cas needs expect"
    if op == "incr" and type(c.get("by", 1)) is not int:
        return "by must be an integer"
    if op == "append" and (type(c.get("max", 1)) is not int or not 1 <= c.get("max", 1) <= 1000):
        return "max must be between 1 and 1000"
    return None
