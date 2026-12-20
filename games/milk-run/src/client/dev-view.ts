/**
 * A dev-only harness for the 3D view (`boot.ts` loads it in place of the game for `?view`; a build
 * leaves it out): a `View` full-window over a `LocalRoom` race of CPU floats, with no HUD, no room
 * and no shell.
 *
 * Query: `?view`, then `&track=<id>`, `&focus=<slot>`, `&mode=chase|overview|cinematic|intro|attract`,
 * `&karts=<n>`, `&seed=<n>`, `&demo=1` (pickups, hits and puddles forced on a timer),
 * `&pause=1` (no animation-frame loop: drive it from `__view.frame()`).
 *
 * `globalThis.__view` = { view, room, frame(n), run(ticks), snapshot(), perf(), size(w, h) }:
 * `frame()` steps the race a tick and draws without `requestAnimationFrame` (a hidden pane gets none).
 */

import { COUNTDOWN_TICKS, PLAYER_COLORS, TICK_HZ } from "../shared/constants";
import { BOOST, ITEM_CHURN, ITEM_SHIELD, ITEM_SPILL, SHIELD, churnPose, hitKart, standings, type Kart } from "../shared/sim";
import { pointAt, trackById } from "../shared/tracks";
import { Attract } from "./attract";
import { LocalRoom } from "./loopback";
import { View, type DrawChurn, type DrawKart } from "./view";

const q = new URLSearchParams(location.search);
const track = trackById(q.get("track") ?? "village-green");
const n = Math.max(1, Math.min(8, Number(q.get("karts") ?? 8)));
const mode = q.get("mode") ?? "chase";
const demo = q.get("demo") === "1";
const seed = Number(q.get("seed") ?? 12345);

if (!document.getElementById("dev-stage")) {
  // The page is the game's (`index.html`): clear it and set out our own.
  document.body.innerHTML = `<div id="dev-stage" style="position:fixed;inset:0;background:#222"></div><div id="dev-hud" style="position:fixed;left:8px;top:8px;color:#fff;background:rgba(0,0,0,.45);padding:4px 8px;border-radius:6px;font:12px system-ui;white-space:pre;pointer-events:none"></div>`;
  document.body.className = "";
}
const stage = document.getElementById("dev-stage")!;
const hud = document.getElementById("dev-hud")!;
const view = new View();
view.canvas.style.cssText = "display:block;width:100%;height:100%";
view.mount(stage);
addEventListener("resize", () => view.resize());

const seats = Array.from({ length: n }, (_, slot) => ({ slot, cpu: (["hard", "normal", "easy"] as const)[slot % 3] }));
let room = new LocalRoom(track, seats, seed, 3);
view.setTrack(track);
view.snap();
let focus = Math.min(n - 1, Number(q.get("focus") ?? 0));
const attract = mode === "attract" ? new Attract(view) : null;
let clock = performance.now();
const drawn: DrawKart[] = [];
const churns: DrawChurn[] = [];
let demoAt = 0;
let demoStep = 0;

if (mode !== "intro") room.world.tick = room.world.go = COUNTDOWN_TICKS;

/** Forced effects on the focused float and the one behind it, in turn. */
function forceDemo(): void {
  const w = room.world;
  const k = w.karts[focus];
  if (!k) return;
  const order = standings(w);
  const other = w.karts[order[(order.indexOf(focus) + 1) % order.length]] ?? k;
  switch (demoStep++ % 6) {
    case 0:
      k.boost = BOOST.ticks;
      break;
    case 1:
      k.shield = SHIELD.ticks;
      break;
    case 2:
      hitKart(w, k, -1, ITEM_SPILL);
      break;
    case 3: {
      // A puddle on the road ahead of the focused float.
      const p = pointAt(w.track, k.along + 260, k.d);
      w.spills.push({ id: w.nextId++, owner: other.slot, x: p.x, y: p.y, life: 30 * TICK_HZ });
      break;
    }
    case 4:
      // A churn from behind.
      w.churns.push({ id: w.nextId++, owner: other.slot, along: k.along - 200, d: k.d, life: 4 * TICK_HZ });
      break;
    case 5:
      for (const f of w.karts) if (f && f.item === 0) f.item = [ITEM_CHURN, ITEM_SPILL, ITEM_SHIELD][f.slot % 3];
      break;
  }
}

function step(): void {
  const w = room.world;
  if (w.tick >= w.end) {
    room = new LocalRoom(track, seats, (seed + w.tick) >>> 0, 3);
    room.world.tick = room.world.go = COUNTDOWN_TICKS;
    view.clearEffects();
    view.snap();
    return;
  }
  room.step();
  view.events(w.events, (s) => PLAYER_COLORS[s % PLAYER_COLORS.length]);
  w.events = [];
  if (demo && w.tick > w.go && w.tick - demoAt > 2 * TICK_HZ) {
    demoAt = w.tick;
    forceDemo();
  }
}

function draw(now: number): void {
  if (attract) {
    attract.frame(now);
    return;
  }
  const w = room.world;
  drawn.length = 0;
  for (const k of w.karts as (Kart | null)[]) {
    if (!k) continue;
    drawn.push({
      slot: k.slot,
      k,
      color: PLAYER_COLORS[k.slot % PLAYER_COLORS.length],
      pose: { x: k.x, y: k.y, a: k.a },
      ghost: k.fin > 0,
    });
  }
  churns.length = 0;
  for (const c of w.churns) churns.push({ id: c.id, owner: c.owner, pose: churnPose(w.track, c) });
  const intro = mode === "intro" ? Math.min(1, w.tick / COUNTDOWN_TICKS) : 1;
  view.draw(
    {
      karts: drawn,
      churns,
      spills: w.spills,
      crates: w.pads,
      focus: mode === "overview" ? -1 : focus,
      intro,
      cinematic: mode === "cinematic",
    },
    now,
  );
  const k = w.karts[focus];
  hud.textContent = `${track.name} · ${mode} · tick ${w.tick} · float ${focus + 1}${k ? ` lap ${k.lap} speed ${Math.round(Math.hypot(k.vx, k.vy))}` : ""}\n${JSON.stringify(perf())}`;
}

/** Steps the race `ticks` ticks and draws one frame, on a clock of its own (no animation frames). */
function frame(ticks = 1): void {
  for (let i = 0; i < ticks; i++) step();
  clock += (1000 / TICK_HZ) * ticks;
  draw(clock);
}

function perf() {
  return { frameMs: +view.frameTime.toFixed(2), pixelRatio: view.pixelRatio, ...view.info };
}

addEventListener("keydown", (e) => {
  if (e.key === "ArrowRight") focus = (focus + 1) % n;
  if (e.key === "ArrowLeft") focus = (focus + n - 1) % n;
});

if (q.get("pause") !== "1") {
  let last = performance.now();
  let acc = 0;
  const loop = (now: number) => {
    acc += Math.min(200, now - last);
    last = now;
    while (acc >= 1000 / TICK_HZ) {
      acc -= 1000 / TICK_HZ;
      if (!attract) step();
    }
    clock = now;
    draw(now);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

Object.assign(globalThis, {
  __view: {
    view,
    get room() {
      return room;
    },
    frame,
    /** Steps the race `ticks` ticks without drawing (fast-forward). */
    run(ticks: number) {
      for (let i = 0; i < ticks; i++) step();
    },
    snapshot: () => view.snapshot(),
    perf,
    size: (w: number | null, h = 0) => view.setFixedSize(w ? { w, h } : null),
    setFocus: (s: number) => {
      focus = s;
      view.snap();
    },
  },
});
