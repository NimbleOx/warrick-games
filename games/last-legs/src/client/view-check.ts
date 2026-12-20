/**
 * A dev page for the view (`/last-legs/?check`): a full-window canvas running a
 * `LocalRoom` of CPU runners with the real `View`, without the rest of the app.
 *
 *   &ids=hammers,pads   the sections, in order (default: a random plan's)
 *   &d=1                how hard, 0 to 1 (default 0.6)
 *   &focus=0            whom the camera follows (−1: the field)
 *   &seed=123           the course's and the CPUs' seed
 *   &n=8                how many runners
 *   &cpu=hard           the CPUs' level (default: a mix)
 *   &play=1             slot 0 is yours: ← → or A/D, Space/W/↑ jump, Shift/S/↓ dive
 *   &away=5             a runner to draw as away (default: none)
 *   &gallery=1          every pose side by side, standing still (no race)
 *   &speed=0.25         slow motion
 *
 * Keys: 0–7 follow a runner, F the field, [ and ] the previous or next runner, P pause,
 * . one tick on, R start again, M toggle slow motion. A hidden page steps on a timer.
 */

import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { COUNTDOWN_TICKS, MAX_RUNNERS, PLAYER_COLORS, TICK_HZ, placesFor } from "../shared/constants";
import { buildCourse, planCourse, type Course } from "../shared/course";
import { SECTIONS } from "../shared/sections";
import {
  DIVE,
  DONE,
  DOWN,
  IN_DIVE,
  IN_JUMP,
  IN_LEFT,
  IN_RIGHT,
  R,
  RISE,
  TUNE,
  UP,
  isDone,
  newRunner,
  type Runner,
} from "../shared/sim";
import { LocalRoom } from "./loopback";
import { View } from "./view";
import type { DrawFrame, DrawRunner } from "./view-api";

const q = new URLSearchParams(location.search);
const num = (k: string, d: number): number => (q.has(k) && !Number.isNaN(Number(q.get(k))) ? Number(q.get(k)) : d);
let seed = num("seed", Math.floor(Math.random() * 1e9));
const known = new Set(SECTIONS.map((s) => s.id));
const ids = (q.get("ids") ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter((s) => known.has(s));
const d = Math.max(0, Math.min(1, num("d", 0.6)));
const count = Math.max(1, Math.min(MAX_RUNNERS, num("n", MAX_RUNNERS)));
const level = q.get("cpu") as CpuLevel | null;
const play = q.get("play") === "1";
const gallery = q.get("gallery") === "1";
let speed = num("speed", 1);
let focus = num("focus", 0);
const awaySlot = num("away", -1);
const MIX: CpuLevel[] = ["hard", "normal", "easy", "normal", "hard", "normal", "easy", "normal"];
const NAMES = ["Shanks", "Stilts", "Totter", "Pins", "Gams", "Hobble", "Lanky", "Trotter"];

const view = new View();
// The page is the game's: take it over.
document.title = "Last Legs · view check";
document.body.replaceChildren();
document.body.style.cssText = "margin:0;height:100%;overflow:hidden;background:#1f6f7a";
const stage = document.createElement("div");
stage.style.cssText = "position:fixed;inset:0";
const info = document.createElement("div");
info.style.cssText =
  "position:fixed;left:8px;top:8px;padding:6px 10px;border-radius:10px;background:rgb(20 16 30 / 0.6);color:#fff;" +
  "font:600 12px/1.45 Nunito,ui-rounded,system-ui,sans-serif;white-space:pre;pointer-events:none";
document.body.append(stage, info);
view.mount(stage);
addEventListener("resize", () => view.resize());

let course: Course;
let room: LocalRoom | null = null;
const drawn: DrawRunner[] = [];
const prev = Array.from({ length: MAX_RUNNERS }, () => ({ x: 0, y: 0, a: 0 }));
const frame: DrawFrame = { course: null!, tick: 0, saws: [], runners: drawn, focus, go: COUNTDOWN_TICKS };
let clock = 0;
let paused = false;
let stepOnce = false;
let held = 0;

function start(): void {
  course = buildCourse({ seed, ids: ids.length ? ids : planCourse(seed, 1, 3).ids, d });
  drawn.length = 0;
  if (gallery) {
    startGallery();
  } else {
    const order = Array.from({ length: count }, (_, i) => i);
    room = new LocalRoom(
      course,
      order.map((slot) => ({ slot, cpu: play && slot === 0 ? null : (level ?? MIX[slot]) })),
      seed,
      placesFor(count),
    );
    for (const r of room.world.runners) {
      if (!r) continue;
      drawn.push({
        slot: r.slot,
        name: play && r.slot === 0 ? "You" : NAMES[r.slot],
        color: PLAYER_COLORS[r.slot],
        me: play && r.slot === 0,
        away: r.slot === awaySlot,
        r,
        x: r.x,
        y: r.y,
        a: r.a,
      });
      prev[r.slot].x = r.x;
      prev[r.slot].y = r.y;
      prev[r.slot].a = r.a;
    }
    clock = 0;
    frame.saws = room.world.saws;
    frame.go = room.world.go;
  }
  frame.course = course;
  view.setCourse(course);
  view.clearEffects();
  view.snap();
}

// ---------------------------------------------------------------------------------------------
// The gallery: one runner in each pose, standing still, labelled by its tag.

const POSES = ["stand · safe", "you", "jump up", "jump down", "dive", "down", "rise", "done"];

function startGallery(): void {
  room = null;
  const x0 = course.startX + 40;
  POSES.forEach((name, i) => {
    const r = newRunner(i, x0 + i * 70, -R);
    drawn.push({ slot: i, name, color: PLAYER_COLORS[i], me: name === "you", away: i === 7, r, x: r.x, y: r.y, a: 0 });
  });
  frame.saws = Array<number>(course.saws.length * 2).fill(0);
  frame.go = 0;
  focus = 4;
}

function poseGallery(now: number): void {
  const t = now / 1000;
  for (const dr of drawn) {
    const r = dr.r;
    r.coy = TUNE.coyote;
    r.mode = UP;
    r.vx = r.vy = 0;
    r.a = 0;
    r.safe = 0;
    r.face = 1;
    let y = -R;
    switch (dr.name) {
      case "you":
        r.vx = 270;
        break;
      case "jump up":
        r.coy = 0;
        r.vy = -420;
        y -= 50;
        break;
      case "jump down":
        r.coy = 0;
        r.vy = 420;
        y -= 30;
        break;
      case "dive":
        r.mode = DIVE;
        r.coy = 0;
        r.a = 1.35;
        r.vx = 450;
        y -= 14;
        break;
      case "down":
        r.mode = DOWN;
        r.a = t * 5;
        break;
      case "rise": {
        // Down, then getting up, over and over.
        const p = (t * 0.8) % 1;
        r.mode = p < 0.4 ? DOWN : RISE;
        r.t = p < 0.4 ? 0 : Math.max(0, Math.round(22 * (1 - (p - 0.4) / 0.6)));
        r.a = p < 0.4 ? 0.9 : 0.9 * (r.t / 22);
        break;
      }
      case "done":
        r.mode = DONE;
        r.face = -1;
        break;
      case "stand · safe":
        r.safe = t % 4 < 2 ? 30 : 0;
        break;
    }
    dr.y = y;
    dr.a = r.a;
  }
}

// ---------------------------------------------------------------------------------------------
// The loop.

function stepRoom(ticks: number): void {
  if (!room) return;
  const w = room.world;
  for (let i = 0; i < ticks && !isDone(w); i++) {
    for (const r of w.runners) {
      if (!r) continue;
      prev[r.slot].x = r.x;
      prev[r.slot].y = r.y;
      prev[r.slot].a = r.a;
    }
    if (play) room.input(0, w.tick, held);
    room.step();
    if (w.events.length) {
      view.events(w.events);
      w.events.length = 0;
    }
  }
}

let last = 0;
let fps = 60;
function tick(now: number): void {
  const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
  if (dt) fps += (1 / dt - fps) * 0.05;
  last = now;
  if (gallery) poseGallery(now);
  else if (room) {
    const w = room.world;
    if (!paused) clock += dt * TICK_HZ * speed;
    if (stepOnce) {
      clock = w.tick + 1;
      stepOnce = false;
    }
    const target = Math.floor(clock);
    if (target > w.tick) stepRoom(Math.min(10, target - w.tick));
    if (w.tick < target) clock = w.tick;
    const f = paused ? 1 : Math.max(0, Math.min(1, clock - w.tick));
    for (const dr of drawn) {
      const r = w.runners[dr.slot] as Runner;
      const p = prev[dr.slot];
      const far = (r.x - p.x) ** 2 + (r.y - p.y) ** 2 > 120 * 120;
      const k = far ? 1 : f;
      dr.x = p.x + (r.x - p.x) * k;
      dr.y = p.y + (r.y - p.y) * k;
      dr.a = p.a + (r.a - p.a) * k;
    }
    frame.tick = w.tick - 1 + f;
    if (isDone(w) && !paused) setTimeout(start, 1500);
  }
  frame.focus = focus;
  view.draw(frame, now);
  const me = drawn.find((x) => x.slot === focus);
  const modes = ["UP", "DIVE", "DOWN", "RISE", "OUT", "DONE"];
  info.textContent =
    `seed ${seed} · d ${d} · ${course.sections.map((s) => s.id).join(", ")}\n` +
    `tick ${room ? room.world.tick : "—"} · ${Math.round(fps)} fps${paused ? " · paused" : ""}${speed !== 1 ? ` · ×${speed}` : ""}\n` +
    (me
      ? `following ${me.name}: ${modes[me.r.mode]} x ${Math.round(me.r.x)} y ${Math.round(me.r.y)} cp ${me.r.cp}`
      : "following the field") +
    (play ? "\n← → move · Space jump · Shift dive" : "\n0–7 follow · F field · [ ] · P pause · . step · R restart · M slow");
}

function loop(now: number): void {
  tick(now);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
// A hidden page gets no animation frames: step and draw on a timer instead.
setInterval(() => {
  if (document.hidden || performance.now() - last > 200) tick(performance.now());
}, 50);

// ---------------------------------------------------------------------------------------------
// Keys.

const KEYS: Record<string, number> = {
  ArrowLeft: IN_LEFT,
  KeyA: IN_LEFT,
  ArrowRight: IN_RIGHT,
  KeyD: IN_RIGHT,
  Space: IN_JUMP,
  KeyW: IN_JUMP,
  ArrowUp: IN_JUMP,
  ShiftLeft: IN_DIVE,
  ShiftRight: IN_DIVE,
  KeyS: IN_DIVE,
  ArrowDown: IN_DIVE,
};

addEventListener("keydown", (e) => {
  if (play && KEYS[e.code] !== undefined) {
    held |= KEYS[e.code];
    e.preventDefault();
    return;
  }
  if (/^Digit[0-7]$/.test(e.code)) focus = Number(e.code.slice(5));
  else if (e.code === "KeyF") focus = -1;
  else if (e.code === "BracketLeft") focus = (focus + count - 1) % count;
  else if (e.code === "BracketRight") focus = (focus + 1) % count;
  else if (e.code === "KeyP") paused = !paused;
  else if (e.code === "Period") stepOnce = true;
  else if (e.code === "KeyM") speed = speed === 1 ? 0.25 : 1;
  else if (e.code === "KeyR") {
    seed = (seed + 1) >>> 0;
    start();
  } else return;
  if (/^Digit|KeyF|Bracket/.test(e.code)) view.snap();
});
addEventListener("keyup", (e) => {
  if (KEYS[e.code] !== undefined) held &= ~KEYS[e.code];
});

start();
// For poking at from the console.
Object.assign(window, {
  check: {
    view,
    frame,
    start,
    get room() {
      return room;
    },
    /** Jump ahead this many ticks (effects and all). */
    skip(n: number) {
      stepRoom(n);
      if (room) clock = room.world.tick;
    },
    follow(slot: number) {
      focus = slot;
      view.snap();
    },
  },
});
