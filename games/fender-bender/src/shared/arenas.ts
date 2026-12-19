import { datan2 } from "@warrick/kit/shared/dmath";

/**
 * Arenas are data: the walls (a rectangle from 0, 0 to w, h), the obstacles in it, where karts
 * start and where pickups appear, and what the screen needs to draw it. To add one, add an object
 * to `ARENAS` (the `quad` and `facing` helpers below make a symmetric one short to write).
 *
 * Units: x right, y down, angles in radians from +x towards +y. A kart is a circle of radius 20.
 */

/** What an obstacle looks like on screen. The sim only sees its shape. */
export type ObstacleLook = "dome" | "pillar" | "planter" | "crate" | "barrier";

/** A round obstacle: its centre and radius. */
export interface CircleObstacle {
  kind: "circle";
  x: number;
  y: number;
  r: number;
  look: ObstacleLook;
}

/** An axis-aligned box: its centre and half its width (`hx`) and height (`hy`). */
export interface BoxObstacle {
  kind: "box";
  x: number;
  y: number;
  hx: number;
  hy: number;
  look: ObstacleLook;
}

export type Obstacle = CircleObstacle | BoxObstacle;

/** Where a kart starts or comes back, and which way it faces. */
export interface Spawn {
  x: number;
  y: number;
  a: number;
}

export interface Point {
  x: number;
  y: number;
}

/** Colours for the screen to build the arena in. */
export interface ArenaTheme {
  floor: string;
  lines: string;
  wall: string;
  obstacle: string;
  accent: string;
  sky: string;
}

export interface Arena {
  /** The `arena` setting's value. */
  id: string;
  name: string;
  /** One line for the settings and the loading card. */
  blurb: string;
  w: number;
  h: number;
  obstacles: Obstacle[];
  /** Eight, one per kart; dealt at random each round. */
  spawns: Spawn[];
  pads: Point[];
  theme: ArenaTheme;
}

/** A point and its mirror images across the arena's centre lines: four points (fewer on an axis). */
export function quad(w: number, h: number, dx: number, dy: number): Point[] {
  const cx = w / 2;
  const cy = h / 2;
  const xs = dx === 0 ? [cx] : [cx - dx, cx + dx];
  const ys = dy === 0 ? [cy] : [cy - dy, cy + dy];
  const out: Point[] = [];
  for (const y of ys) for (const x of xs) out.push({ x, y });
  return out;
}

/** Spawn points at these places, each facing the arena's centre. */
export function facing(w: number, h: number, points: Point[]): Spawn[] {
  return points.map((p) => ({ x: p.x, y: p.y, a: datan2(h / 2 - p.y, w / 2 - p.x) }));
}

const TD_W = 2400;
const TD_H = 1500;

/**
 * Top Deck: the roof of a car park. A skylight dome in the middle, a ring of four pillars around
 * it, four long planters further out, and open lanes along the walls. Symmetric left to right and
 * top to bottom, so no spawn point or pad is better than its mirror.
 */
const TOP_DECK: Arena = {
  id: "top-deck",
  name: "Top Deck",
  blurb: "A car-park roof: a skylight dome, pillars and planters.",
  w: TD_W,
  h: TD_H,
  obstacles: [
    { kind: "circle", x: TD_W / 2, y: TD_H / 2, r: 150, look: "dome" },
    ...quad(TD_W, TD_H, 300, 220).map((p): Obstacle => ({ kind: "circle", ...p, r: 38, look: "pillar" })),
    ...quad(TD_W, TD_H, 560, 330).map((p): Obstacle => ({ kind: "box", ...p, hx: 130, hy: 40, look: "planter" })),
  ],
  spawns: facing(TD_W, TD_H, [...quad(TD_W, TD_H, 1020, 600), ...quad(TD_W, TD_H, 0, 640), ...quad(TD_W, TD_H, 1090, 0)]),
  pads: [...quad(TD_W, TD_H, 0, 420), ...quad(TD_W, TD_H, 640, 0), ...quad(TD_W, TD_H, 820, 520)],
  theme: {
    floor: "#3a3f4f",
    lines: "#f2efe6",
    wall: "#ffd23d",
    obstacle: "#6b7186",
    accent: "#4fd18b",
    sky: "#9fc7e8",
  },
};

export const ARENAS: readonly Arena[] = [TOP_DECK];

/** The arena with this id, or the first one if there's none (a setting saved by an older build). */
export function arenaById(id: string): Arena {
  return ARENAS.find((a) => a.id === id) ?? ARENAS[0];
}
