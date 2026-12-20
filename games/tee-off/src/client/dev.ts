/**
 * The renderer's dev page (dev.html; not part of the shipped build). A local world on one hole:
 * drag anywhere to putt ball 0, buttons fire each effect, links switch holes.
 *
 * ?hole=<index or id>  the hole (keys [ and ] step through them, r starts it again)
 * ?cpu=1               CPU golfers play the other balls
 * ?balls=<1–8>         how many balls (4)
 * ?portrait=1          a phone-shaped canvas, to see the turned layout
 * ?aim=<0–1>           show a still aim guide at that power (towards the cup)
 * ?away=1              the last ball's player is away (dimmed)
 */
import { unlockAudio } from "@warrick/kit/client/audio";
import { CPU_LEVELS } from "@warrick/kit/shared/constants";
import { newBudget, newGolfer, think, type Golfer } from "../shared/ai";
import { MAX_BALLS, PLAYER_COLORS, STEPS_PER_ROOM_TICK, TICK_HZ } from "../shared/constants";
import { COURSE, holeAt, holeById } from "../shared/course";
import {
  canPutt,
  EV_BACK,
  EV_BALL,
  EV_BLOCK,
  EV_BOOST,
  EV_BUMPER,
  EV_HOLED,
  EV_JUMP,
  EV_LAND,
  EV_LIP,
  EV_MOVER,
  EV_OOB,
  EV_PUTT,
  EV_SAND,
  EV_SPLASH,
  EV_TUNNEL_IN,
  EV_TUNNEL_OUT,
  EV_WALL,
  newWorld,
  putt,
  puttProblem,
  stepWorld,
  TUNE,
  type SimEvent,
  type World,
} from "../shared/sim";
import { ZONE_BOOST, ZONE_WATER } from "../shared/hole";
import { createRenderer } from "./render";
import type { Aim, Scene } from "./scene";
import { sfx } from "./sfx";

const q = new URLSearchParams(location.search);
const canvas = document.getElementById("c") as HTMLCanvasElement;
const bar = document.getElementById("bar")!;
const stage = document.getElementById("stage")!;
if (q.get("portrait") === "1") stage.classList.add("portrait");

const holeParam = q.get("hole") ?? "0";
const hole = /^\d+$/.test(holeParam)
  ? holeAt(Math.min(COURSE.holes.length - 1, Number(holeParam)))
  : (holeById(holeParam) ?? holeAt(0));
const nBalls = Math.max(1, Math.min(MAX_BALLS, Number(q.get("balls") ?? 4)));
const cpu = q.get("cpu") === "1";
const stillAim = q.has("aim") ? Number(q.get("aim")) : null;
const NAMES = ["You", "Mia", "Otto", "Juniper", "Bo", "Calloway", "Wren", "Pip"];

const renderer = createRenderer(canvas);
let world: World;
let golfers: Golfer[] = [];
let t0 = 0;
let pending: SimEvent[] = [];
let aim: Aim | null = null;

function reset(): void {
  const slots = Array.from({ length: nBalls }, (_, i) => i);
  world = newWorld(hole, slots);
  world.tick = world.go;
  golfers = slots.map((i) => newGolfer(CPU_LEVELS[i % 3], i + 1));
  t0 = performance.now() - (world.tick / TICK_HZ) * 1000;
  renderer.setHole(hole);
}
reset();

function advance(): void {
  const target = Math.floor(((performance.now() - t0) / 1000) * TICK_HZ);
  if (target - world.tick > 30) t0 = performance.now() - ((world.tick + 30) / TICK_HZ) * 1000;
  while (world.tick < target) {
    if (cpu && world.tick % STEPS_PER_ROOM_TICK === 0) {
      const budget = newBudget();
      golfers.forEach((g, slot) => {
        if (slot === 0) return;
        const p = think(g, world, slot, budget);
        if (p) putt(world, slot, p.angle, p.power);
      });
    }
    stepWorld(world);
  }
  if (world.events.length > 300) world.events.splice(0, world.events.length - 300);
}
setInterval(advance, 50);

// ---------------------------------------------------------------------------------------------
// Drawing.

let frames = 0;
let fpsAt = performance.now();
let fps = 0;
const status = document.createElement("span");
status.id = "status";

function frame(): void {
  requestAnimationFrame(frame);
  drawOnce();
}

function drawOnce(): void {
  advance();
  const b0 = world.balls[0];
  let shownAim = aim;
  if (!shownAim && stillAim !== null && b0) {
    shownAim = { angle: Math.atan2(hole.cup.y - b0.y, hole.cup.x - b0.x), power: stillAim, ready: canPutt(world, 0) };
  }
  const events = world.events.concat(pending);
  world.events.length = 0;
  pending = [];
  sfx.events(events, 0);
  const scene: Scene = {
    hole,
    tick: world.tick + Math.min(1, ((performance.now() - t0) / 1000) * TICK_HZ - world.tick),
    go: world.go,
    end: world.end,
    balls: world.balls.flatMap((b, slot) =>
      b
        ? [
            {
              slot,
              x: b.x,
              y: b.y,
              z: b.z,
              state: b.state,
              color: PLAYER_COLORS[slot],
              name: NAMES[slot],
              mine: slot === 0,
              away: q.get("away") === "1" && slot === nBalls - 1 && slot !== 0,
            },
          ]
        : [],
    ),
    canPutt: canPutt(world, 0),
    aim: shownAim,
    events,
  };
  renderer.draw(scene);
  frames++;
  const now = performance.now();
  if (now - fpsAt > 500) {
    fps = Math.round((frames * 1000) / (now - fpsAt));
    frames = 0;
    fpsAt = now;
    const b = world.balls[0];
    status.textContent = `${hole.name} (par ${hole.par}) · strokes ${b?.strokes ?? 0}/${hole.strokeLimit} · ${puttProblem(world, 0) ?? "ready"} · ${fps} fps · scale ${renderer.scale.toFixed(2)}`;
  }
}
requestAnimationFrame(frame);

// ---------------------------------------------------------------------------------------------
// A minimal drag: from anywhere, back and let go.

let drag: { x: number; y: number; id: number } | null = null;
canvas.addEventListener("pointerdown", (e) => {
  unlockAudio();
  const p = renderer.toWorld(e.clientX, e.clientY);
  drag = { x: p.x, y: p.y, id: e.pointerId };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener("pointermove", (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const p = renderer.toWorld(e.clientX, e.clientY);
  const dx = drag.x - p.x;
  const dy = drag.y - p.y;
  aim = { angle: Math.atan2(dy, dx), power: Math.min(1, Math.hypot(dx, dy) / 260), ready: canPutt(world, 0) };
});
const release = (e: PointerEvent): void => {
  if (!drag || e.pointerId !== drag.id) return;
  if (aim && aim.power >= TUNE.minPower) putt(world, 0, aim.angle, aim.power);
  drag = null;
  aim = null;
};
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", () => {
  drag = null;
  aim = null;
});

// ---------------------------------------------------------------------------------------------
// The bar: holes, options, effects.

function link(label: string, params: Record<string, string | null>, on = false): HTMLAnchorElement {
  const u = new URLSearchParams(location.search);
  for (const [k, v] of Object.entries(params)) v === null ? u.delete(k) : u.set(k, v);
  const a = document.createElement("a");
  a.href = `?${u}`;
  a.textContent = label;
  if (on) a.className = "on";
  bar.append(a);
  return a;
}
function button(label: string, fn: () => void): void {
  const b = document.createElement("button");
  b.textContent = label;
  b.addEventListener("click", () => {
    unlockAudio();
    fn();
    b.blur();
  });
  bar.append(b);
}
function sep(): void {
  const s = document.createElement("span");
  s.className = "sep";
  s.textContent = "|";
  bar.append(s);
}

COURSE.holes.forEach((h, i) => link(`${i + 1} ${h.name}`, { hole: String(i) }, i === hole.index));
sep();
link(cpu ? "cpu: on" : "cpu: off", { cpu: cpu ? null : "1" }, cpu);
link(q.get("portrait") === "1" ? "portrait: on" : "portrait: off", { portrait: q.get("portrait") === "1" ? null : "1" });
link("8 balls", { balls: nBalls === 8 ? null : "8" }, nBalls === 8);
link("away", { away: q.get("away") === "1" ? null : "1" }, q.get("away") === "1");
for (const p of ["0.02", "0.3", "0.7", "1"]) link(`aim ${p}`, { aim: stillAim === Number(p) ? null : p }, stillAim === Number(p));
button("reset", reset);
sep();

/** Ball 0's position, or the tee. */
const me = (): { x: number; y: number } => world.balls[0] ?? hole.tee;
const fire = (ev: SimEvent): void => void pending.push(ev);
const water = hole.zones.find((z) => z.kind === ZONE_WATER);
const bumper = hole.posts.findIndex((p) => p.bumper);
const boost = hole.zones.findIndex((z) => z.kind === ZONE_BOOST);
button("putt", () => fire([EV_PUTT, 0, 0.6]));
button("rail", () => {
  const s = hole.segs[0];
  const b = world.balls[0];
  if (b) {
    b.x = s.ax + s.dx / 2 + s.nx * 16;
    b.y = s.ay + s.dy / 2 + s.ny * 16;
    fire([EV_WALL, 0, 900]);
  }
});
button("block", () => fire([EV_BLOCK, 0, 700]));
button("mover", () => hole.movers.length && fire([EV_MOVER, 0, 0, 600]));
button("bumper", () => bumper >= 0 && fire([EV_BUMPER, 0, bumper, 600]));
button("ball", () => fire([EV_BALL, 0, 1, 600]));
button("sand", () => fire([EV_SAND, 0]));
button("splash +1", () => {
  const p = water ? { x: water.shape.cx, y: water.shape.cy } : me();
  fire([EV_SPLASH, 0, p.x, p.y, 1]);
});
button("out +1", () => fire([EV_OOB, 0, me().x, me().y - 60, 1]));
button("boost", () => boost >= 0 && fire([EV_BOOST, 0, boost]));
button("tunnel", () => {
  if (!hole.tunnels.length) return;
  fire([EV_TUNNEL_IN, 0, 0]);
  setTimeout(() => fire([EV_TUNNEL_OUT, 0, 0]), 600);
});
button("jump", () => {
  fire([EV_JUMP, 0, 900]);
  setTimeout(() => fire([EV_LAND, 0, me().x + 80, me().y]), 500);
});
button("lip", () => fire([EV_LIP, 0]));
button("holed", () => fire([EV_HOLED, 0, 2]));
button("holed (other)", () => fire([EV_HOLED, 1, 3]));
button("back", () => fire([EV_BACK, 0, me().x, me().y]));
sep();
button("beep", () => sfx.countdown());
button("go", () => sfx.go());
button("card", () => sfx.card());
button("won", () => sfx.fanfare(true));
button("lost", () => sfx.fanfare(false));
bar.append(status);

addEventListener("keydown", (e) => {
  const n = COURSE.holes.length;
  if (e.key === "]" || e.key === "[") {
    const u = new URLSearchParams(location.search);
    u.set("hole", String((hole.index + (e.key === "]" ? 1 : n - 1)) % n));
    location.search = String(u);
  } else if (e.key === "r") reset();
});
addEventListener("resize", () => renderer.resize());

/** For poking at from the console (a hidden preview pane runs no animation frames). */
Object.assign(window, {
  teeDev: {
    renderer,
    get world() {
      return world;
    },
    draw: drawOnce,
    /** Run the clock on `ms` and draw, without waiting for it. */
    skip(ms: number): void {
      t0 -= ms;
      drawOnce();
    },
    /** Time `n` draws (ms each). */
    bench(n = 120): number {
      const a = performance.now();
      for (let i = 0; i < n; i++) drawOnce();
      return (performance.now() - a) / n;
    },
    putt: (slot: number, angle: number, power: number) => putt(world, slot, angle, power),
    aim: (a: Aim | null) => void (aim = a),
  },
});
