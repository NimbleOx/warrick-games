import { buildHole, type HoleDef, type Hole, type Pt } from "../src/shared/hole";
import {
  newWorld,
  stepWorld,
  ST_AIR,
  ST_ROLL,
  ST_TUNNEL,
  ST_WAIT,
  type Ball,
  type SimEvent,
  type World,
} from "../src/shared/sim";

/** A green so big its rails are never reached: room to measure rolls in. */
export const FAR: Pt[] = [
  [-4000, -4000],
  [5000, -4000],
  [5000, 5000],
  [-4000, 5000],
];
/** The whole world, railed all round. */
export const BOX: Pt[] = [
  [0, 0],
  [1200, 0],
  [1200, 720],
  [0, 720],
];

/** A hole for tests: the given parts on a plain def (cup tucked in a far corner unless given). */
export function testHole(parts: Partial<HoleDef> = {}): Hole {
  return buildHole({
    id: "test",
    name: "Test",
    par: 3,
    strokeLimit: 6,
    seconds: 60,
    difficulty: 1,
    tee: [100, 360],
    cup: [1170, 690],
    green: [FAR],
    ...parts,
  });
}

/** A world past its countdown, with balls in `slots`. */
export function started(hole: Hole, slots: number[] = [0], bump = true): World {
  const w = newWorld(hole, slots, { bump });
  w.tick = w.go;
  return w;
}

/** Put a ball somewhere, resting (or moving at `speed` along `a`, rolling not from a putt). */
export function place(w: World, slot: number, x: number, y: number, speed = 0, a = 0): Ball {
  const b = w.balls[slot]!;
  b.x = x;
  b.y = y;
  b.sx = x;
  b.sy = y;
  b.vx = Math.cos(a) * speed;
  b.vy = Math.sin(a) * speed;
  b.state = speed > 0 ? ST_ROLL : 1;
  return b;
}

/** Step n ticks, collecting the events (and clearing them as the room does). */
export function run(w: World, n: number): SimEvent[] {
  const out: SimEvent[] = [];
  for (let i = 0; i < n; i++) {
    stepWorld(w);
    out.push(...w.events);
    w.events.length = 0;
  }
  return out;
}

const moving = (b: Ball): boolean => b.state === ST_ROLL || b.state === ST_AIR || b.state === ST_TUNNEL || b.state === ST_WAIT;

/** Step until `b` stops moving (at most `max` ticks); returns the ticks taken and the events. */
export function settle(w: World, b: Ball, max = 1200): { ticks: number; events: SimEvent[] } {
  const events: SimEvent[] = [];
  let ticks = 0;
  while (moving(b) && ticks < max) {
    stepWorld(w);
    events.push(...w.events);
    w.events.length = 0;
    ticks++;
  }
  return { ticks, events };
}

export const ofKind = (events: SimEvent[], kind: number): SimEvent[] => events.filter((e) => e[0] === kind);
export const speed = (b: Ball): number => Math.hypot(b.vx, b.vy);
