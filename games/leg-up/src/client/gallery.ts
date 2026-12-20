// The view's test bench (dev only, at /leg-up/gallery.html): runs a level here with the shared
// sim on a fixed 60 Hz timer and draws it with the game's `View`, with keys of its own; plays back
// the levels' recorded solutions; and lists them.
//
//   ?level=<id|test|demo>  which level (default: demo, below, which has one of every part and look);
//                          `attract` shows the home screen's scene instead
//   &count=2|3|4           how many characters (default 4)
//   &pose=1                a still world with poses faked by hand (carrying, gripping, hanging,
//                          an offered hand, being carried, ropes, tipped seesaws), in three
//                          tableaux: keys 1, 2, 3
//   &t=1|2|3               which tableau to open on
//   &slot=0..3             whom the camera follows (default: everyone in pose mode, else 0)
//   &zoom=<x>              the camera's zoom, times its usual
//
//   ?level=<id>&count=2|3|4|solo&replay=1   plays test/solutions/<id>.<count>.json (`&shot=<s>`:
//                          straight to that time on the level's clock, then paused; `&slot=`: follow one)
//   ?list=1                every level's replays, linked
//
// Keys (playing): arrows or WASD to move, Space jump, Shift grab, Tab switch character (the one left
// keeps hold if grab was down, so one can offer a hand while you play the other), P ping, F frame
// everyone, R restart, + and − zoom. Keys (replay): Space pause, . or → one tick (paused), 1 2 4 8
// speed, Tab follow the next one (or everyone), R restart, + and −, L the list.
// `window.__lu` holds the view and the world, for poking from the console.
import {
  CHAR_H,
  IN_DOWN,
  IN_GRAB,
  IN_JUMP,
  IN_LEFT,
  IN_RIGHT,
  IN_UP,
  INTRO_TICKS,
  PLAYER_COLORS,
  RESPAWN_TICKS,
} from "../shared/constants";
import { buildLevel } from "../shared/level";
import { LEVELS } from "../shared/levels";
import { TEST_LEVEL } from "../shared/levels/test-level";
import { newWorld, playTicks, stepWorld } from "../shared/sim";
import type { Count, Level, LevelDef, World } from "../shared/types";
import { H_BOX, H_CHAR, H_HANG, H_LEDGE, H_NONE } from "../shared/types";
import { Attract } from "./attract";
import { Replay, WHOS, hasRecording, levelVersion, loadRecording, type Who } from "./replay";
import { type Cast, View } from "./view";

/** A level with at least one of every part and every look, so every drawing shows in one place. */
export const DEMO_LEVEL: LevelDef = {
  id: "demo",
  name: "Gallery",
  idea: "Every part, every look.",
  w: 2600,
  h: 900,
  spawn: { x: 160, y: 780 },
  parts: [
    // Ground, with a pool in it, and a wall at the left.
    { t: "solid", x: 0, y: 780, w: 900, h: 120 },
    { t: "solid", x: 1060, y: 780, w: 640, h: 120 },
    { t: "solid", x: 1700, y: 780, w: 900, h: 120 },
    { t: "solid", x: 0, y: 260, w: 40, h: 520, look: "stone" },
    { t: "hazard", x: 900, y: 806, w: 160, h: 94, look: "water" },
    { t: "hazard", x: 1730, y: 754, w: 84, h: 26, look: "spikes" },
    // Timber and stone to climb: the stone is 160 high, so the second one up needs a hand.
    { t: "solid", x: 230, y: 620, w: 170, h: 22, look: "wood" },
    { t: "solid", x: 560, y: 620, w: 160, h: 160, look: "stone" },
    { t: "solid", x: 1170, y: 640, w: 220, h: 26, a: -12, look: "wood" },
    { t: "solid", x: 2140, y: 520, w: 120, h: 30, look: "wood" },
    { t: "solid", x: 2260, y: 440, w: 30, h: 160, look: "wood" },
    { t: "solid", x: 2290, y: 560, w: 310, h: 40, look: "ground" },
    // Loose boxes: a crate to carry, a heavy crate, a plank, a block, and a seesaw.
    { t: "box", id: "crate", x: 320, y: 740, w: 40, h: 40 },
    { t: "box", id: "heavy", x: 1100, y: 720, w: 60, h: 60, carry: false, look: "crate" },
    { t: "box", id: "plank", x: 1400, y: 762, w: 200, h: 18 },
    { t: "box", id: "block", x: 1610, y: 710, w: 70, h: 70, look: "block" },
    { t: "seesaw", x: 1860, y: 700, w: 260, h: 18, tilt: 18 },
    // Plates: one, one that needs three, and one that latches.
    { t: "plate", id: "a", x: 760, y: 780, w: 70 },
    { t: "plate", id: "b", x: 1460, y: 780, w: 90, need: 3 },
    { t: "plate", id: "c", x: 2160, y: 780, w: 60, latch: true },
    // Movers: a lift, a bridge over the pool, a door before the exit.
    { t: "mover", x: 440, y: 760, w: 100, h: 18, dx: 0, dy: -220, when: { any: ["a", "b"] }, look: "lift" },
    { t: "mover", x: 900, y: 776, w: 160, h: 14, dx: -150, dy: 0, when: { not: "c" }, look: "bridge" },
    { t: "mover", x: 2330, y: 600, w: 28, h: 180, dx: 0, dy: -170, when: { all: ["a", "b"] }, look: "door" },
    { t: "checkpoint", x: 1110, y: 780 },
    { t: "checkpoint", x: 2020, y: 780 },
    { t: "sign", x: 320, y: 470, text: "Up you go!" },
    { t: "sign", x: 1560, y: 560, text: "Three on the plate\nopens the door" },
    { t: "exit", x: 2400, y: 680, w: 150, h: 100 },
  ],
  stars: { 2: [30, 60], 3: [30, 60], 4: [30, 60] },
};

const NAMES = ["Maple", "Pip", "Juniper", "Ash"];
const TICK_MS = 1000 / 60;

const q = new URLSearchParams(location.search);
const levelId = q.get("level") ?? "demo";
const canvas = document.getElementById("view") as HTMLCanvasElement;
const info = document.getElementById("info")!;

/** A level by id: the demo, the test level, or one of the game's. */
function levelDef(id: string): LevelDef | undefined {
  return id === "demo" ? DEMO_LEVEL : id === "test" ? TEST_LEVEL : LEVELS.find((l) => l.id === id);
}

/** A notice across the middle of the page (null hides it). */
function notice(text: string | null): void {
  let el = document.getElementById("msg");
  if (!el) {
    el = document.createElement("div");
    el.id = "msg";
    el.style.cssText =
      "position:fixed;left:50%;top:38%;transform:translate(-50%,-50%);max-width:min(640px,90vw);padding:14px 20px;" +
      "border-radius:14px;background:rgba(43,29,22,0.88);color:#fff4dc;font-weight:800;font-size:15px;line-height:1.45;" +
      "white-space:pre-wrap;text-align:center;pointer-events:none";
    document.body.append(el);
  }
  el.hidden = text === null;
  el.textContent = text ?? "";
}

/** Ticks as m:ss.cc. */
function clock(ticks: number): string {
  const cs = Math.max(0, Math.round((ticks / 60) * 100));
  const s = Math.floor(cs / 100);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
}

/** Draw costs over the last two seconds. */
const times: number[] = [];
function cost(ms: number): string {
  times.push(ms);
  if (times.length > 120) times.shift();
  const avg = times.reduce((s, x) => s + x, 0) / times.length;
  return `draw ${avg.toFixed(2)} ms avg, ${Math.max(...times).toFixed(2)} worst`;
}

// ---------------------------------------------------------------------------------------------
// The list of replays.

function list(): void {
  // (The page's own style shows the canvas as a block, which `hidden` doesn't beat.)
  canvas.style.display = "none";
  info.style.display = "none";
  document.body.style.overflow = "auto";
  const page = document.createElement("div");
  page.style.cssText = "padding:24px 28px;color:#fff4dc;font-weight:700;line-height:1.6";
  const link = (href: string, text: string, ok = true) =>
    `<a href="${href}" style="color:${ok ? "#ffd27a" : "#c99a86"};margin-right:14px">${text}</a>`;
  const rows = LEVELS.map((l, i) => {
    const runs = WHOS.map((who) => {
      const href = `?level=${encodeURIComponent(l.id)}&count=${who}&replay=1`;
      return hasRecording(l.id, who)
        ? link(href, String(who))
        : `<span style="color:#9c8273;margin-right:14px">${who}: none</span>`;
    }).join("");
    return `<tr><td style="padding-right:18px">${i + 1}. ${l.name} <span style="color:#c9b49a">(${l.id})</span></td><td>${runs}</td><td>${link(`?level=${encodeURIComponent(l.id)}&count=2`, "play")}</td></tr>`;
  }).join("");
  page.innerHTML =
    `<h2 style="margin:0 0 8px">Leg Up: recorded solutions</h2>` +
    `<p style="margin:0 0 14px;color:#c9b49a">Replays of test/solutions/&lt;id&gt;.&lt;count&gt;.json. ${link("?level=demo", "The demo level")}</p>` +
    `<table>${rows}</table>`;
  document.body.append(page);
}

// ---------------------------------------------------------------------------------------------
// A replay.

async function replay(): Promise<void> {
  const view = new View(canvas);
  view.zoom = Number(q.get("zoom")) || 1;
  const raw = q.get("count") ?? "2";
  const who: Who = raw === "solo" ? "solo" : (Math.min(4, Math.max(2, Number(raw) || 2)) as Count satisfies Who);
  const def = levelDef(levelId);
  const head = `Replay: ${levelId} for ${who}`;
  const fail = (why: string) => {
    notice(`${head}\n${why}`);
    info.textContent = `${head}\n${why}\nL: the list of replays`;
    addEventListener("keydown", (e) => {
      if (e.key === "l" || e.key === "L") location.search = "?list=1";
    });
  };
  if (!def) return fail(`There's no level "${levelId}".`);
  const rec = await loadRecording(levelId, who);
  if (rec === null) return fail(`There's no recording: test/solutions/${levelId}.${who}.json is missing.`);
  if (rec instanceof Error) return fail(`The recording can't be read: ${rec.message}`);
  let r: Replay;
  try {
    r = new Replay(def, rec);
  } catch (e) {
    return fail(`The level can't be built: ${e instanceof Error ? e.message : e}`);
  }
  const changed = levelVersion(def, who) !== rec.version;
  const count = r.world.chars.length;
  let follow = q.has("slot") ? Math.min(count - 1, Math.max(0, Number(q.get("slot")) || 0)) : -1;
  let speed = 1;
  let paused = false;
  let broken: string | null = null;
  const cast = (): Cast[] =>
    r.world.chars.map((c) => ({
      slot: c.slot,
      name: who === "solo" ? `Solo ${c.slot + 1}` : NAMES[c.slot],
      color: PLAYER_COLORS[c.slot],
      mine: c.slot === follow,
    }));
  const step = (): boolean => {
    try {
      const events = r.step();
      if (events.length) view.events(events, r.world);
      return true;
    } catch (e) {
      broken = `The sim failed at tick ${r.world.tick}: ${e instanceof Error ? e.message : e}`;
      paused = true;
      return false;
    }
  };
  const restart = (shot: number | null) => {
    broken = null;
    r.reset();
    view.setLevel(r.world.level, cast());
    if (shot !== null) {
      // Straight there, as fast as it goes, then paused.
      // (The clock is 0 all through the intro: a shot past 0 starts after it.)
      while (!r.over && (playTicks(r.world) < shot * 60 || (shot > 0 && r.world.tick < INTRO_TICKS))) {
        try {
          r.step();
        } catch (e) {
          broken = `The sim failed at tick ${r.world.tick}: ${e instanceof Error ? e.message : e}`;
          break;
        }
      }
      paused = true;
    }
  };
  const shotAt = q.has("shot") ? Math.max(0, Number(q.get("shot")) || 0) : null;
  restart(shotAt);

  addEventListener("keydown", (e) => {
    if (e.key === " ") {
      e.preventDefault();
      paused = !paused;
    } else if ((e.key === "." || e.key === "ArrowRight") && paused) step();
    else if ("1248".includes(e.key) && e.key.length === 1) speed = Number(e.key);
    else if (e.key === "Tab" || e.key === "f" || e.key === "F") {
      e.preventDefault();
      follow = follow + 1 >= count ? -1 : follow + 1;
      view.setCast(cast());
    } else if (e.key === "r" || e.key === "R") {
      restart(null);
      paused = false;
    } else if (e.key === "=" || e.key === "+") view.zoom = Math.min(4, view.zoom * 1.25);
    else if (e.key === "-") view.zoom = Math.max(0.3, view.zoom / 1.25);
    else if (e.key === "l" || e.key === "L") location.search = "?list=1";
  });

  // Steps on a timer (not animation frames), so a hidden tab keeps going.
  let last = performance.now();
  let budget = 0;
  setInterval(() => {
    const now = performance.now();
    const ticks = (now - last) / TICK_MS;
    last = now;
    if (paused || r.over) {
      budget = 0;
      return;
    }
    budget = Math.min(budget + ticks * speed, 60);
    while (budget >= 1 && !r.over) {
      budget--;
      if (!step()) break;
    }
  }, TICK_MS);

  const status = (): string => {
    const w = r.world;
    if (broken) return broken;
    if (w.done !== null) return `done at ${clock(playTicks(w))} (recorded ${clock(rec.ticks)})`;
    if (r.over)
      return `didn't finish: gave up at ${clock(playTicks(w))}, 10 s past the recording's ${clock(rec.ticks)}${changed ? " (the level has changed since it was recorded: npm run record)" : ""}`;
    return `playing: recorded ${clock(rec.ticks)}`;
  };
  function frame(now: number): void {
    const w = r.world;
    const dim = who === "solo" && r.mode !== "both" ? [r.mode === "first" ? 1 : 0] : [];
    view.draw(w, { focus: follow < 0 ? [] : [follow], dim, now });
    const done = w.done !== null;
    notice(broken ?? (r.over && !done ? `This recording doesn't finish the level.\n${status()}` : null));
    info.textContent =
      `${w.level.name} (${levelId}) · replay for ${who}${changed ? " · the level has changed since this was recorded" : ""}\n` +
      `tick ${w.tick} · clock ${clock(playTicks(w))} · ${speed}×${paused ? " · paused" : ""} · following ${follow < 0 ? "everyone" : cast()[follow].name}` +
      `${who === "solo" ? ` · playing ${r.mode}` : ""}\n` +
      `${done ? "DONE " : ""}${status()}\n` +
      `${cost(view.lastDrawMs)}\n` +
      `Space pause · . or → step · 1 2 4 8 speed · Tab follow · R restart · +/− zoom · L list`;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  addEventListener("resize", () => view.resize());
  (globalThis as { __lu?: unknown }).__lu = {
    view,
    replay: r,
    get world() {
      return r.world;
    },
    pause: (on = true) => {
      paused = on;
    },
    step,
  };
}

// ---------------------------------------------------------------------------------------------
// Playing a level, or a still world of faked poses.

let level: Level;
let world: World;
let tableau = 1;

function live(): void {
  const count = Math.min(4, Math.max(2, Number(q.get("count")) || 4)) as Count;
  const posing = q.get("pose") === "1";
  const def = levelDef(levelId) ?? DEMO_LEVEL;
  const showAttract = levelId === "attract";
  const attract = showAttract ? new Attract(canvas) : null;
  attract?.run(true);
  const view = attract?.view ?? new View(canvas);
  level = buildLevel(def, count);
  world = newWorld(level);
  let driven = Math.min(count - 1, Math.max(0, Number(q.get("slot")) || 0));
  let frameAll = posing && !q.has("slot");
  tableau = Math.min(3, Math.max(1, Number(q.get("t")) || 1));
  view.zoom = Number(q.get("zoom")) || 1;
  /** What the characters not being driven hold down (grab, kept from a switch; or set from the console). */
  let kept: number[] = [];

  const cast = (): Cast[] =>
    world.chars.map((c) => ({ slot: c.slot, name: NAMES[c.slot], color: PLAYER_COLORS[c.slot], mine: c.slot === driven }));

  function start(): void {
    if (attract) return;
    if (posing) {
      const withRope: LevelDef = { ...DEMO_LEVEL, parts: [...DEMO_LEVEL.parts, { t: "rope", len: 220, pairs: [[0, 1]] }] };
      level = buildLevel(tableau === 3 ? withRope : DEMO_LEVEL, 4);
      world = newWorld(level);
      world.tick = 200;
    } else {
      level = buildLevel(def, count);
      world = newWorld(level);
    }
    kept = world.chars.map(() => 0);
    view.setLevel(level, cast());
  }
  start();

  const held = new Set<string>();
  addEventListener("keydown", (e) => {
    if (e.key === "Tab") {
      e.preventDefault();
      // The one left keeps hold, as on your own in the game.
      kept[driven] = bits() & IN_GRAB;
      driven = (driven + 1) % world.chars.length;
      kept[driven] = 0;
      view.setCast(cast());
      return;
    }
    if (e.key === "p" || e.key === "P") view.ping(driven);
    if (e.key === "f" || e.key === "F") frameAll = !frameAll;
    if (e.key === "r" || e.key === "R") start();
    if (e.key === "=" || e.key === "+") view.zoom = Math.min(4, view.zoom * 1.25);
    if (e.key === "-") view.zoom = Math.max(0.3, view.zoom / 1.25);
    if (posing && "123".includes(e.key)) {
      tableau = Number(e.key);
      start();
    }
    if (e.key === " " || e.key.startsWith("Arrow")) e.preventDefault();
    held.add(e.code);
  });
  addEventListener("keyup", (e) => held.delete(e.code));
  addEventListener("blur", () => held.clear());

  function bits(): number {
    const on = (...codes: string[]) => codes.some((c) => held.has(c));
    let b = 0;
    if (on("ArrowLeft", "KeyA")) b |= IN_LEFT;
    if (on("ArrowRight", "KeyD")) b |= IN_RIGHT;
    if (on("ArrowUp", "KeyW")) b |= IN_UP;
    if (on("ArrowDown", "KeyS")) b |= IN_DOWN;
    if (on("Space")) b |= IN_JUMP;
    if (on("ShiftLeft", "ShiftRight")) b |= IN_GRAB;
    return b;
  }

  let begun = performance.now();
  let stepped = 0;
  setInterval(() => {
    if (posing || attract) return;
    const due = Math.floor((performance.now() - begun) / TICK_MS);
    if (due - stepped > 10) stepped = due - 10;
    while (stepped < due) {
      const inputs = world.chars.map((c) => (c.slot === driven ? bits() : (kept[c.slot] ?? 0)));
      stepWorld(world, inputs);
      stepped++;
      if (world.events.length) {
        view.events(world.events, world);
        world.events.length = 0;
      }
    }
  }, TICK_MS);

  function frame(now: number): void {
    if (attract) attract.frame(now);
    else {
      if (posing) fake(now / 1000);
      view.draw(world, { focus: frameAll ? [] : [driven], now });
    }
    info.textContent =
      `${level.name} (${level.id}) for ${level.count}${posing ? `, poses ${tableau} (keys 1 2 3)` : ""}\n` +
      `${cost(view.lastDrawMs)} · tick ${world.tick}${world.done !== null ? " · done" : ""}\n` +
      `arrows/WASD move · Space jump · Shift grab · Tab switch (keeps grab) · P ping · F frame all · R restart · +/− zoom`;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  addEventListener("resize", () => view.resize());

  (globalThis as { __lu?: unknown }).__lu = {
    view,
    get world() {
      return world;
    },
    restart: () => {
      begun = performance.now();
      stepped = 0;
      start();
    },
    /** Holds these input bits down on a character that isn't being driven (0 lets go). */
    hold: (slot: number, b: number) => {
      kept[slot] = b;
    },
    /** Which character the keys drive. */
    drive: (slot: number) => {
      driven = slot;
      kept[slot] = 0;
      view.setCast(cast());
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Poses faked by hand on a still world.

const GROUND = 780;
const STAND = GROUND - CHAR_H / 2;
const STONE_TOP = 620;

function fake(t: number): void {
  const w = world;
  w.tick = 400;
  const box = (id: string) => level.boxes.findIndex((b) => b.id === id);
  for (const c of w.chars) {
    c.hk = H_NONE;
    c.hi = -1;
    c.by = -1;
    c.dead = 0;
    c.home = false;
    c.air = 0;
    c.vx = 0;
    c.vy = 0;
    c.bits = 0;
  }
  const [a, b, c, d] = w.chars;
  // The seesaw rocks; the heavy crate leans.
  const saw = level.boxes.findIndex((x) => x.pivot);
  if (saw >= 0) w.boxes[saw].a = Math.sin(t * 0.9) * level.boxes[saw].tilt;
  const heavy = w.boxes[box("heavy")];
  heavy.a = 0.12;
  heavy.y = 750 - 2;
  // Plates and movers go through their states.
  w.plates[0].on = Math.sin(t * 0.7) > 0;
  w.plates[0].load = w.plates[0].on ? 1 : 0;
  w.plates[1].load = Math.floor(t / 1.2) % 4;
  w.plates[1].on = w.plates[1].load >= 3;
  w.plates[2].on = Math.floor(t / 4) % 2 === 1;
  w.plates[2].load = w.plates[2].on ? 1 : 0;
  level.movers.forEach((m, i) => {
    const p = 0.5 - 0.5 * Math.cos(t * 0.6 + i);
    w.movers[i].p = p;
    w.movers[i].x = m.x + m.w / 2 + m.dx * p;
    w.movers[i].y = m.y + m.h / 2 + m.dy * p;
  });

  if (tableau === 1) {
    // Carrying a crate; two carrying a plank between them; hanging from a ledge.
    const crate = box("crate");
    a.x = 300;
    a.y = STAND;
    a.face = 1;
    a.hk = H_BOX;
    a.hi = crate;
    w.boxes[crate].x = a.x + Math.sin(t * 3) * 1.5;
    w.boxes[crate].y = a.y - a.hh - 20 - 2;
    w.boxes[crate].a = Math.sin(t * 3) * 0.04;
    const plank = box("plank");
    const pk = w.boxes[plank];
    pk.x = 1500;
    pk.y = 742;
    pk.a = Math.sin(t * 1.4) * 0.05;
    b.x = 1408;
    b.y = STAND;
    b.face = 1;
    b.hk = H_BOX;
    b.hi = plank;
    b.hx = -94;
    b.hy = 0;
    c.x = 1592;
    c.y = STAND;
    c.face = -1;
    c.hk = H_BOX;
    c.hi = plank;
    c.hx = 94;
    c.hy = 0;
    // Hanging from the stone's lip: the top front corner of the body at the lip.
    d.x = 560 - d.hw;
    d.y = STONE_TOP + d.hh + Math.sin(t * 2) * 1;
    d.face = 1;
    d.air = 20;
    d.hk = H_LEDGE;
    d.hx = 560;
    d.hy = STONE_TOP;
  } else if (tableau === 2) {
    // Carrying a teammate overhead; one crouched at the stone's edge offers a hand, and another
    // hangs from it.
    a.x = 1250;
    a.y = STAND;
    a.face = 1;
    a.hk = H_CHAR;
    a.hi = 1;
    a.vx = 0;
    b.x = 1250;
    b.y = a.y - CHAR_H - 2;
    b.by = 0;
    b.face = 1;
    b.air = 10;
    c.x = 560 + c.hw + 1;
    c.y = STONE_TOP - CHAR_H / 2;
    c.face = -1;
    c.bits = IN_GRAB;
    const hanging = Math.floor(t / 3) % 2 === 1;
    if (hanging) {
      d.face = 1;
      d.hk = H_HANG;
      d.hi = 2;
      d.hx = c.face * c.hw;
      d.hy = c.hh + 36;
      d.x = c.x + d.hx - d.face * d.hw;
      d.y = c.y + d.hy + d.hh + Math.sin(t * 2.2) * 1.5;
      d.air = 30;
    } else {
      d.face = 1;
      d.x = 500;
      d.y = STAND;
    }
  } else {
    // Running, jumping, out and back, home; a rope between the runner and the jumper.
    a.x = 300 + Math.sin(t * 1.2) * 140;
    a.vx = Math.cos(t * 1.2) * 1.2 * 140;
    a.face = a.vx >= 0 ? 1 : -1;
    a.y = STAND;
    const u = (t * 0.9) % 1.2;
    const hgt = Math.max(0, 600 * u - 900 * u * u);
    b.x = 160;
    b.vy = hgt > 0 ? -600 + 1800 * u : 0;
    b.y = STAND - hgt;
    b.air = hgt > 0 ? 10 : 0;
    b.face = 1;
    c.x = 1300;
    c.y = STAND - 4;
    c.dead = Math.floor(t / 1.5) % 2 ? RESPAWN_TICKS : 0;
    d.x = 2450;
    d.y = STAND;
    d.home = true;
    d.face = -1;
  }
}

// ---------------------------------------------------------------------------------------------
// Which page this is (last, once everything above is defined).

if (q.get("list") === "1") list();
else if (q.get("replay") === "1") void replay();
else live();
