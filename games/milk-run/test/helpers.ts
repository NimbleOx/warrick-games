import { newWorld, packInput, placeKart, stepWorld, angleTo, type Kart, type World } from "../src/shared/sim";
import { buildTrack, pointAt, type Track, type TrackDef } from "../src/shared/tracks";

const THEME: TrackDef["theme"] = {
  wall: "hedge",
  road: "#555555",
  grass: "#66aa44",
  sky: "#ffccaa",
  fog: "#ddccbb",
  scenery: [],
  seed: 1,
};

/** A long oval: two 20,000-unit straights joined by bends of radius 1500 (flat out). No crates. */
export const OVAL: Track = buildTrack({
  id: "oval",
  name: "Oval",
  blurb: "",
  points: [
    ...Array.from({ length: 17 }, (_, i): [number, number] => [i * 1250, 0]),
    [21061, 439],
    [21500, 1500],
    [21061, 2561],
    ...Array.from({ length: 17 }, (_, i): [number, number] => [20000 - i * 1250, 3000]),
    [-1061, 2561],
    [-1500, 1500],
    [-1061, 439],
  ],
  half: 110,
  verge: 50,
  crates: [],
  theme: THEME,
});

/** A huge circle with a road 8000 wide: open ground to measure handling on. */
export const FIELD: Track = buildTrack({
  id: "field",
  name: "Field",
  blurb: "",
  points: Array.from({ length: 24 }, (_, i): [number, number] => {
    const a = (i / 24) * 2 * Math.PI;
    return [Math.round(30000 * Math.cos(a)), Math.round(30000 * Math.sin(a))];
  }),
  half: 4000,
  verge: 50,
  crates: [],
  theme: THEME,
});

/** The oval with one row of crates a quarter of the way round. */
export const CRATED: Track = buildTrack({ ...OVAL.def, id: "crated", crates: [0.25] });

/** A world past its countdown, with floats in `slots` on the grid. */
export function started(slots: number[], track: Track = OVAL, seed = 1, laps = 3): World {
  const w = newWorld(track, slots, seed, laps);
  w.tick = w.go;
  return w;
}

/** Stand a float at a distance along the lap and offset, heading `a` off the track's way, moving at `speed` along its heading. */
export function place(w: World, slot: number, along: number, d = 0, speed = 0, a = 0): Kart {
  const k = placeKart(w, slot, along, 0);
  const p = pointAt(w.track, along, d);
  k.x = p.x;
  k.y = p.y;
  k.a = p.a + a;
  k.d = d;
  k.vx = Math.cos(k.a) * speed;
  k.vy = Math.sin(k.a) * speed;
  return k;
}

/** Step the world n times with these inputs (by slot), collecting the events. */
export function run(
  w: World,
  n: number,
  inputs: (number | undefined)[] | ((w: World) => (number | undefined)[]) = [],
): number[][] {
  const events: number[][] = [];
  for (let i = 0; i < n; i++) {
    stepWorld(w, typeof inputs === "function" ? inputs(w) : inputs);
    events.push(...w.events);
    w.events = [];
  }
  return events;
}

/** A simple driver for tests: gas on, steering for the centre line a little ahead. */
export function follow(w: World, slot: number, d = 0, gas = true): number {
  const k = w.karts[slot];
  if (!k) return 0;
  const p = pointAt(w.track, k.along + 150, d);
  return packInput(Math.max(-1, Math.min(1, angleTo(k, p.x, p.y) * 2)), gas, false, false);
}

export const ofKind = (events: number[][], kind: number): number[][] => events.filter((e) => e[0] === kind);
