import { buildHole, circle, rect, type Hole, type HoleDef } from "../src/shared/hole";

/**
 * Small holes of the tests' own, so the tests of the format, the sim and frames hold whatever the
 * course becomes. (The course's own checks are in `course.test.ts`.)
 */

/** Open felt round a pond, a slope, a bumper and a slider. */
export const POND: HoleDef = {
  id: "pond",
  name: "Pond",
  par: 3,
  strokeLimit: 7,
  seconds: 75,
  difficulty: 2,
  tee: [160, 360],
  cup: [1040, 360],
  green: [
    [
      [80, 80],
      [1120, 80],
      [1120, 640],
      [80, 640],
    ],
  ],
  features: [
    { kind: "water", shape: circle(600, 360, 110) },
    { kind: "slope", shape: rect(420, 96, 360, 120), dir: 90, strength: 220 },
    { kind: "bumper", at: [600, 570] },
    { kind: "slider", from: [880, 210], to: [880, 510], length: 140, angle: 90, period: 3 },
  ],
};

/** Two greens across water: a boost, a ramp, a tunnel to the island and a spinner. */
export const ISLAND: HoleDef = {
  id: "island",
  name: "Island",
  par: 3,
  strokeLimit: 7,
  seconds: 90,
  difficulty: 3,
  tee: [150, 480],
  cup: [1040, 300],
  green: [
    [
      [60, 120],
      [620, 120],
      [620, 600],
      [60, 600],
    ],
    [
      [800, 180],
      [1140, 180],
      [1140, 540],
      [800, 540],
    ],
  ],
  features: [
    { kind: "water", shape: rect(625, 100, 170, 520) },
    { kind: "boost", shape: rect(300, 380, 140, 70), dir: -15 },
    { kind: "ramp", at: [550, 360], dir: 0, length: 90, width: 70 },
    { kind: "tunnel", in: [110, 170], out: [870, 480], dir: -30 },
    { kind: "spinner", at: [140, 300], reach: 58, period: 2.4 },
  ],
};

const built = new Map<HoleDef, Hole>();

/** A fixture compiled once. */
export function fixture(def: HoleDef): Hole {
  let h = built.get(def);
  if (!h) built.set(def, (h = buildHole(def)));
  return h;
}
