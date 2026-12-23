"use strict";

const $ = (id) => document.getElementById(id);
const token = location.pathname === "/host" ? location.hash.slice(1) : "";
const isHost = token !== "";
document.body.className = isHost ? "host" : "audience";

let state = null;
const setText = (el, text) => { if (el.textContent !== String(text)) el.textContent = text; };

// ---------------------------------------------------------------- the ring

const SVG = "http://www.w3.org/2000/svg";
const ring = $("ring");
const circles = new Map(); // id -> {x, y, group, id, role, at}
const links = [];
const calm = matchMedia("(prefers-reduced-motion: reduce)");

function svg(tag, attrs, parent) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  parent.append(el);
  return el;
}

function buildRing(ids) {
  const radius = ids.length > 5 ? 52 : 62;
  const spots = ids.map((_, i) => {
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / ids.length;
    return { x: 320 + 235 * Math.cos(angle), y: 268 + 188 * Math.sin(angle) };
  });
  ids.forEach((a, i) => ids.slice(i + 1).forEach((b, k) => {
    const p = spots[i], q = spots[i + 1 + k];
    links.push({ a, b, el: svg("line", { class: "link", x1: p.x, y1: p.y, x2: q.x, y2: q.y }, ring) });
  }));
  ring.pulses = svg("g", {}, ring);
  ids.forEach((id, i) => {
    const { x, y } = spots[i];
    const group = svg("g", { class: "node", transform: `translate(${x} ${y})` }, ring);
    svg("circle", { r: radius }, group);
    const parts = { x, y, group, last: 0 };
    parts.id = svg("text", { class: "id", y: -8 }, group);
    parts.id.textContent = id;
    parts.role = svg("text", { class: "role", y: 14 }, group);
    parts.at = svg("text", { class: "at", y: 33 }, group);
    const attack = () => {
      if (!canAttack()) return;
      const up = state.nodes.find((n) => n.id === id).up;
      act(up ? "kill" : "revive", { node: id });
    };
    group.addEventListener("click", attack);
    group.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); attack(); }
    });
    circles.set(id, parts);
  });
}

function pulse(from, to) {
  if (calm.matches || document.hidden || ring.pulses.childElementCount > 24) return;
  const a = circles.get(from), b = circles.get(to);
  const dot = svg("circle", { class: "pulse", r: 7, cx: a.x, cy: a.y }, ring.pulses);
  dot.animate([{ transform: "none" }, { transform: `translate(${b.x - a.x}px, ${b.y - a.y}px)` }],
    { duration: 420, easing: "ease-in-out" }).onfinish = () => dot.remove();
}

const ROLE = { leader: "leader", follower: "follower", candidate: "campaigning", precandidate: "looking…" };
const canAttack = () => state && (isHost || state.open_chaos);

function drawRing(s) {
  if (!circles.size) buildRing(s.nodes.map((n) => n.id));
  ring.classList.toggle("attackable", canAttack());
  const byId = new Map(s.nodes.map((n) => [n.id, n]));
  for (const n of s.nodes) {
    const c = circles.get(n.id);
    // A cut-off old leader keeps the title for a moment. Show who really leads.
    const role = !n.up ? "down" : ROLE[n.role];
    const look = !n.up ? "down" : n.id === s.leader ? "leader"
      : n.role === "candidate" || n.role === "precandidate" ? "campaign" : "";
    const cls = `node ${look}`;
    if (c.group.getAttribute("class") !== cls) c.group.setAttribute("class", cls);
    setText(c.role, role);
    setText(c.at, n.up ? `${n.applied.toLocaleString()} entries` : "");
    if (canAttack()) {
      c.group.setAttribute("role", "button");
      c.group.setAttribute("tabindex", "0");
      c.group.setAttribute("aria-label", `${n.id}, ${role}. ${n.up ? "Kill" : "Restart"}`);
    } else {
      for (const a of ["role", "tabindex", "aria-label"]) c.group.removeAttribute(a);
    }
    if (n.up && s.leader && n.id !== s.leader && n.applied > c.last && c.last &&
        n.cut === byId.get(s.leader).cut) pulse(s.leader, n.id);
    c.last = n.up ? n.applied : 0;
  }
  for (const { a, b, el } of links) {
    const p = byId.get(a), q = byId.get(b);
    el.setAttribute("class", `link${s.split && p.cut !== q.cut ? " cut" : ""}${p.up && q.up ? "" : " dead"}`);
  }
}

// ---------------------------------------------------------------- the rest

function statusLine(s) {
  const up = s.nodes.filter((n) => n.up).length;
  const servers = `${up} of ${s.nodes.length} servers up`;
  if (!s.available) return ["bad", `${servers}. No majority, so writes wait instead of getting lost`];
  if (!s.leader || s.traffic.recovering) return ["wait", `${servers}. Electing a new leader…`];
  if (s.split) return ["wait", `${servers}, network split. The majority side carries on under ${s.leader}`];
  return ["", up === s.nodes.length ? `All ${up} servers healthy, ${s.leader} leads`
    : `${servers}, still working. ${s.leader} leads`];
}

function fillList(el, items, key, render, empty) {
  const signature = items.map((i) => i[key]).join() + (items.length ? "" : empty);
  if (el.dataset.signature === signature) return;
  el.dataset.signature = signature;
  el.replaceChildren(...items.map(render));
  if (!items.length && empty) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = empty;
    el.append(li);
  }
}

// Text from other people only ever goes through textContent, never innerHTML.
function wallItem(m) {
  const li = document.createElement("li"), b = document.createElement("b");
  b.textContent = m.name;
  li.append(b, m.text);
  return li;
}

function eventItem(e) {
  const li = document.createElement("li"), t = document.createElement("time"), span = document.createElement("span");
  li.className = e.kind;
  t.textContent = new Date(e.at * 1000).toLocaleTimeString([], { hour12: false });
  span.textContent = e.text;
  li.append(t, span);
  return li;
}

function render(s) {
  state = s;
  const [cls, line] = statusLine(s);
  $("status").className = cls;
  setText($("status"), line);
  drawRing(s);
  setText($("hint"), canAttack() ? "Tap a server to kill it. Tap a dead one to restart it."
    : "The host can let you attack these servers.");

  const t = s.traffic;
  setText($("confirmed"), t.confirmed.toLocaleString());
  setText($("lost"), t.lost.toLocaleString());
  setText($("duplicated"), t.duplicated.toLocaleString());
  $("lost-box").classList.toggle("bad", t.lost > 0);
  $("dup-box").classList.toggle("bad", t.duplicated > 0);
  setText($("rate"), t.per_second.toLocaleString());
  setText($("median"), t.median_ms === null ? "–" : `${t.median_ms} ms`);
  setText($("failover"), t.recovering ? "…" : t.failover_ms === null ? "–" : `${t.failover_ms} ms`);

  setText($("wall-count"), !s.wall_ok ? "waiting for a majority to read from"
    : s.wall_total ? `${s.wall_total} message${s.wall_total === 1 ? "" : "s"}` : "");
  fillList($("messages"), [...s.wall].reverse(), "id", wallItem,
    isHost ? "Nobody has written yet. Scan the code to be first." : "Nobody has written yet. Be first.");
  fillList($("events"), [...s.events].reverse(), "id", eventItem, "Quiet so far.");

  $("monkey").setAttribute("aria-pressed", s.monkey);
  $("open_chaos").setAttribute("aria-pressed", s.open_chaos);
  setText($("split"), s.split ? "Reconnect the network" : "Split the network");
  if (document.activeElement !== $("traffic")) $("traffic").value = t.mode;
  setText($("join-url"), s.join_url);
}

async function send(path, body) {
  try {
    const r = await fetch(path, {
      method: "POST", body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", ...(isHost && { "X-Host-Token": token }) },
    });
    return await r.json();
  } catch {
    return { ok: false, message: "Cannot reach the control room" };
  }
}

function feedback(text, bad) {
  setText($("feedback"), text);
  $("feedback").className = bad ? "bad" : "";
}

async function act(action, extra = {}) {
  const r = await send("/api/act", { action, name: $("name").value, ...extra });
  feedback(r.ok ? "" : r.message, !r.ok);
}

document.querySelectorAll("button[data-act]").forEach((b) => b.addEventListener("click", () => {
  if (!state) return;
  const name = b.dataset.act;
  if (name === "split" && state.split) act("heal");
  else if (name === "monkey" || name === "open_chaos") act(name, { value: !state[name] });
  else act(name);
}));
$("traffic").addEventListener("change", (e) => { act("traffic", { value: e.target.value }); e.target.blur(); });

try { $("name").value = localStorage.getItem("hydra-name") || ""; } catch { /* private mode */ }
$("post").addEventListener("submit", async (e) => {
  e.preventDefault();
  const button = e.target.querySelector("button"), text = $("text").value;
  try { localStorage.setItem("hydra-name", $("name").value); } catch { /* private mode */ }
  button.disabled = true;
  feedback("Waiting for a majority to save it…");
  const r = await send("/api/post", { name: $("name").value, text });
  button.disabled = false;
  if (r.ok) $("text").value = "";
  feedback(r.ok ? `Saved on a majority of servers in ${r.ms} ms` : r.message, !r.ok);
});

function connect() {
  const ws = new WebSocket(`ws${location.protocol === "https:" ? "s" : ""}://${location.host}/ws`);
  ws.onmessage = (e) => render(JSON.parse(e.data));
  ws.onclose = () => {
    $("status").className = "bad";
    setText($("status"), "Control room disconnected. Reconnecting…");
    setTimeout(connect, 1000);
  };
}
connect();
