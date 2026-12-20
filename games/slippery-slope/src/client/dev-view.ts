/**
 * A dev-only harness for the 3D view (`boot.ts` loads it in place of the game for `?view`; a build
 * leaves it out): a `View` full-window over a `LocalRoom` race of CPU sleds, with no HUD, no room
 * and no shell. It sets out its own page.
 *
 * Query: `?view`, then `&course=<id>`, `&focus=<slot>`, `&mode=chase|overview|cinematic|intro`,
 * `&sleds=<n>`, `&seed=<n>`, `&at=<0–1>` (stand every sled that far down the run at the start),
 * `&demo=1` (wipeouts, big air and speed bursts forced on the focused sled on a timer, so every
 * effect can be seen), `&pause=1` (no animation-frame loop: drive it from `__view.frame()`).
 * Arrow keys change the sled followed.
 *
 * `globalThis.__view` = { view, room, frame(n), run(ticks), snapshot(), perf(), size(w, h),
 * setFocus(slot), place(share), put(slot, along, d, speed) }: `frame()` steps the race and draws without
 * `requestAnimationFrame` (a hidden pane gets none).
 */

import { COUNTDOWN_TICKS, PLAYER_COLORS, TICK_HZ } from "../shared/constants";
import { courseById } from "../shared/courses";
import {
  BOOST,
  LANE_GAP,
  CAUSE_ROCK,
  EV_FINISH,
  EV_GATE,
  EV_TAKEOFF,
  placeSled,
  standings,
  TAKEOFF_KICKER,
  wipeOut,
  type Sled,
} from "../shared/sim";
import { LocalRoom } from "./loopback";
import { View, type DrawSled } from "./view";

const q = new URLSearchParams(location.search);
const course = courseById(q.get("course") ?? "marmot-meadow");
const n = Math.max(1, Math.min(8, Number(q.get("sleds") ?? 8)));
const mode = q.get("mode") ?? "chase";
const demo = q.get("demo") === "1";
const seed = Number(q.get("seed") ?? 12345);
const startAt = q.get("at");

document.title = "Slippery Slope · view";
document.body.innerHTML = `<div id="dev-stage" style="position:fixed;inset:0;background:#cfdcea"></div><div id="dev-hud" style="position:fixed;left:8px;top:8px;color:#fff;background:rgba(0,0,0,.45);padding:4px 8px;border-radius:6px;font:12px system-ui;white-space:pre;pointer-events:none"></div>`;
document.body.className = "";
document.body.style.margin = "0";
const stage = document.getElementById("dev-stage")!;
const hud = document.getElementById("dev-hud")!;
const view = new View();
view.canvas.style.cssText = "display:block;width:100%;height:100%";
view.mount(stage);
addEventListener("resize", () => view.resize());

const seats = Array.from({ length: n }, (_, slot) => ({ slot, cpu: (["hard", "normal", "easy"] as const)[slot % 3] }));
let room = newRoom(seed);
view.setCourse(course);
view.snap();
let focus = Math.min(n - 1, Number(q.get("focus") ?? 0));
let clock = performance.now();
const drawn: DrawSled[] = [];
let demoAt = 0;
let demoStep = 0;

function newRoom(sd: number): LocalRoom {
  const r = new LocalRoom(course, seats, sd);
  if (mode !== "intro") r.world.tick = r.world.go = COUNTDOWN_TICKS;
  if (startAt) place(Number(startAt), r);
  return r;
}

/** Stands every sled at a share of the run, across the lanes. */
function place(share: number, r = room): void {
  const along = course.start + (course.finish - course.start) * share;
  for (const s of r.world.sleds) if (s) placeSled(r.world, s.slot, along - (s.slot >> 2) * 90, (s.slot & 3) - 1.5);
  view.clearEffects();
  view.snap();
}

/** Forced effects on the focused sled, in turn. */
function forceDemo(): void {
  const w = room.world;
  const s = w.sleds[focus];
  if (!s) return;
  switch (demoStep++ % 4) {
    case 0:
      // Big air, as off a kicker.
      s.z = 0.5;
      s.vz = 420;
      s.air = 1;
      w.events.push([EV_TAKEOFF, s.slot, TAKEOFF_KICKER, 0]);
      break;
    case 1:
      wipeOut(s, CAUSE_ROCK, w.events);
      break;
    case 2:
      s.boost = BOOST.gate;
      w.events.push([EV_GATE, s.slot, 0]);
      break;
    case 3:
      w.events.push([EV_FINISH, s.slot, 1, w.tick]);
      break;
  }
}

function step(): void {
  const w = room.world;
  if (w.tick >= w.end) {
    room = newRoom((seed + w.tick) >>> 0);
    view.clearEffects();
    view.snap();
    return;
  }
  room.step();
  if (demo && w.tick > w.go && w.tick - demoAt > 2.5 * TICK_HZ) {
    demoAt = w.tick;
    forceDemo();
  }
  view.events(w.events, (s) => PLAYER_COLORS[s % PLAYER_COLORS.length]);
  w.events = [];
}

function draw(now: number): void {
  const w = room.world;
  drawn.length = 0;
  for (const s of w.sleds as (Sled | null)[]) {
    if (!s) continue;
    drawn.push({
      slot: s.slot,
      s,
      color: PLAYER_COLORS[s.slot % PLAYER_COLORS.length],
      pose: { x: s.x, y: s.y, a: s.a, z: s.z },
      ghost: s.fin > 0,
    });
  }
  const intro = mode === "intro" ? Math.min(1, w.tick / COUNTDOWN_TICKS) : 1;
  view.draw({ sleds: drawn, focus: mode === "overview" ? -1 : focus, intro, cinematic: mode === "cinematic" }, now);
  const s = w.sleds[focus];
  const order = standings(w);
  hud.textContent = `${course.name} · ${mode} · tick ${w.tick} · sled ${focus + 1} (${order.indexOf(focus) + 1}th)${
    s ? ` along ${Math.round(s.along)} d ${Math.round(s.d)} speed ${Math.round(Math.hypot(s.vx, s.vy))} z ${s.z.toFixed(1)}` : ""
  }\n${JSON.stringify(perf())}`;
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
      step();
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
    place,
    /** Stands one sled at a distance along and offset across, moving down the run at `speed`. */
    put(slot: number, along: number, d: number, speed = 0) {
      const s = placeSled(room.world, slot, along, d / LANE_GAP);
      s.vx = Math.cos(s.a) * speed;
      s.vy = Math.sin(s.a) * speed;
      view.snap();
      return s;
    },
  },
});
