import { ARENAS, type Arena } from "../src/shared/arenas";
import { newWorld, stepWorld, type Kart, type World } from "../src/shared/sim";

/** Top Deck's walls and spawn points, with nothing in the middle and no pads: room to measure in. */
export const OPEN: Arena = { ...ARENAS[0], id: "open", obstacles: [], pads: [] };
export const TOP_DECK = ARENAS[0];

/** A world past its countdown, with karts in `slots` (each at a dealt spawn point until placed). */
export function started(slots: number[], arena: Arena = OPEN, seed = 1, roundTicks = 60 * 60): World {
  const w = newWorld(arena, slots, seed, roundTicks);
  w.tick = w.go;
  return w;
}

/** Put a kart somewhere, heading `a`, moving at `speed` along `va` (its heading by default). */
export function place(w: World, slot: number, x: number, y: number, a: number, speed = 0, va = a): Kart {
  const k = w.karts[slot]!;
  k.x = x;
  k.y = y;
  k.a = a;
  k.vx = Math.cos(va) * speed;
  k.vy = Math.sin(va) * speed;
  k.w = 0;
  return k;
}

/** Step the world n times with these inputs (by slot), collecting the events. */
export function run(w: World, n: number, inputs: (number | undefined)[] = []): number[][] {
  const events: number[][] = [];
  for (let i = 0; i < n; i++) {
    stepWorld(w, inputs);
    events.push(...w.events);
    w.events = [];
  }
  return events;
}

export const ofKind = (events: number[][], kind: number): number[][] => events.filter((e) => e[0] === kind);
