// From a level as it's written to a level as a number of characters play it, and the checks every
// written level must pass. Levels themselves are data, in levels/.
import { CHAR_H, CHAR_W, SPAWN_GAP, TICK_HZ } from "./constants";
import type { BoxDef, Cond, Count, Level, LevelDef, Pt } from "./types";
import { COUNTS } from "./types";

const RAD = Math.PI / 180;
/** A box this wide or narrower is one a character can carry, unless it says otherwise. */
const CARRY_MAX_W = 60;
/** A box's mass when it gives none: its area over this (a character weighs 1). */
const AREA_PER_MASS = 1600;

/** The plates a condition reads. */
export function condIds(c: Cond): string[] {
  if (typeof c === "string") return [c];
  if ("all" in c) return c.all;
  if ("any" in c) return c.any;
  return [c.not];
}

/** Whether a condition holds, given which plates are down. */
export function condHolds(c: Cond, down: (id: string) => boolean): boolean {
  if (typeof c === "string") return down(c);
  if ("all" in c) return c.all.every(down);
  if ("any" in c) return c.any.some(down);
  return !down(c.not);
}

/** The level for `count` characters: the parts that apply, sorted by kind, with every default filled in. */
export function buildLevel(def: LevelDef, count: Count): Level {
  const level: Level = {
    id: def.id,
    name: def.name,
    idea: def.idea,
    count,
    w: def.w,
    h: def.h,
    solids: [],
    boxes: [],
    plates: [],
    movers: [],
    checkpoints: [{ x: def.spawn.x, y: def.spawn.y }],
    exit: { x: 0, y: 0, w: 0, h: 0 },
    hazards: [],
    ropes: [],
    signs: [],
    stars: [Math.round(def.stars[count][0] * TICK_HZ), Math.round(def.stars[count][1] * TICK_HZ)],
  };
  for (const p of def.parts) {
    if (p.counts && !p.counts.includes(count)) continue;
    switch (p.t) {
      case "solid":
        level.solids.push({ x: p.x, y: p.y, w: p.w, h: p.h, a: (p.a ?? 0) * RAD, look: p.look ?? "ground" });
        break;
      case "box":
      case "seesaw": {
        const pivot = p.t === "seesaw";
        const box: BoxDef = {
          id: (p.t === "box" && p.id) || `b${level.boxes.length}`,
          x: p.x,
          y: p.y,
          w: p.w,
          h: p.h,
          mass: p.mass ?? Math.max(0.2, (p.w * p.h) / AREA_PER_MASS),
          carry: !pivot && ((p.t === "box" && p.carry) ?? p.w <= CARRY_MAX_W),
          look: p.t === "box" ? (p.look ?? (p.w > CARRY_MAX_W * 2 ? "plank" : "crate")) : "plank",
          pivot,
          tilt: (p.t === "seesaw" ? (p.tilt ?? 22) : 0) * RAD,
        };
        level.boxes.push(box);
        break;
      }
      case "plate":
        level.plates.push({ id: p.id, x: p.x, y: p.y, w: p.w, need: p.need ?? 1, latch: p.latch ?? false });
        break;
      case "mover":
        level.movers.push({
          x: p.x,
          y: p.y,
          w: p.w,
          h: p.h,
          dx: p.dx,
          dy: p.dy,
          when: p.when,
          speed: p.speed ?? 120,
          look: p.look ?? "door",
        });
        break;
      case "checkpoint":
        level.checkpoints.push({ x: p.x, y: p.y });
        break;
      case "exit":
        level.exit = { x: p.x, y: p.y, w: p.w, h: p.h };
        break;
      case "hazard":
        level.hazards.push({ x: p.x, y: p.y, w: p.w, h: p.h, look: p.look ?? "spikes" });
        break;
      case "rope": {
        const pairs = p.pairs ?? Array.from({ length: count - 1 }, (_, i): [number, number] => [i, i + 1]);
        for (const [a, b] of pairs) if (a < count && b < count && a !== b) level.ropes.push({ a, b, len: p.len });
        break;
      }
      case "sign":
        level.signs.push({ x: p.x, y: p.y, text: p.text });
        break;
    }
  }
  return level;
}

/** Where a slot's feet go when the characters line up at a checkpoint: side by side, centred on it. */
export function spawnPoint(level: Level, cp: number, slot: number): Pt {
  const at = level.checkpoints[Math.min(cp, level.checkpoints.length - 1)];
  return { x: at.x + (slot - (level.count - 1) / 2) * SPAWN_GAP, y: at.y };
}

/** Stars for finishing in `ticks` of play: 3, 2 or 1. */
export function starsFor(level: Level, ticks: number): number {
  return ticks <= level.stars[0] ? 3 : ticks <= level.stars[1] ? 2 : 1;
}

/**
 * What's wrong with a written level, for every player count: nothing, if it's well formed. It
 * checks the data only (a recorded solution, in the tests, checks it can be finished).
 */
export function checkLevel(def: LevelDef): string[] {
  const bad: string[] = [];
  const say = (count: Count, what: string) => bad.push(`${def.id} for ${count}: ${what}`);
  if (!/^[a-z0-9-]+$/.test(def.id)) bad.push(`${def.id}: an id is lower-case letters, digits and dashes`);
  for (const count of COUNTS) {
    const stars = def.stars[count];
    if (!stars || !(stars[0] > 0 && stars[1] > stars[0])) say(count, "stars must be [three, two] in seconds, three the smaller");
    if (!stars) continue;
    const level = buildLevel(def, count);
    const inside = (x: number, y: number) => x >= 0 && x <= def.w && y >= 0 && y <= def.h;
    if (level.exit.w < CHAR_W * count + 8 || level.exit.h < CHAR_H + 8)
      say(count, "the exit must fit every character side by side");
    if (def.parts.filter((p) => p.t === "exit" && (!p.counts || p.counts.includes(count))).length !== 1)
      say(count, "needs exactly one exit");
    for (const cp of level.checkpoints) {
      const half = ((count - 1) / 2) * SPAWN_GAP + CHAR_W / 2;
      if (!inside(cp.x - half, cp.y - CHAR_H) || !inside(cp.x + half, cp.y))
        say(count, `the checkpoint at ${cp.x}, ${cp.y} doesn't fit every character inside the level`);
    }
    const plates = new Set<string>();
    for (const p of level.plates) {
      if (plates.has(p.id)) say(count, `two plates are called ${p.id}`);
      plates.add(p.id);
      if (p.need < 1 || p.need > 8) say(count, `plate ${p.id} needs ${p.need}`);
    }
    for (const m of level.movers) {
      for (const id of condIds(m.when))
        if (!plates.has(id)) say(count, `a mover waits for a plate called ${id}, and there is none`);
      if (m.speed <= 0) say(count, "a mover's speed must be more than 0");
    }
    const ids = new Set<string>();
    for (const b of level.boxes) {
      if (ids.has(b.id)) say(count, `two boxes are called ${b.id}`);
      ids.add(b.id);
      if (b.mass <= 0) say(count, `box ${b.id} has no mass`);
    }
    for (const r of [...level.solids, ...level.boxes, ...level.movers, ...level.hazards, level.exit]) {
      if (!(r.w > 0 && r.h > 0)) say(count, `something at ${r.x}, ${r.y} has no size`);
    }
    for (const r of level.ropes) if (r.len < CHAR_W * 2) say(count, "a rope is too short to move on");
  }
  return bad;
}
