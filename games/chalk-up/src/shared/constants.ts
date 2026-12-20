/**
 * The table. Everything is in table units: the playing surface (between the noses of the
 * cushions) runs from (0, 0) to (TABLE_W, TABLE_H), x along its length. A ball's centre can get
 * no nearer a cushion than BALL_R.
 *
 * Only + − × ÷ and Math.sqrt here: the sim builds on these numbers, and every engine must get the
 * same bits (see `sim.ts`).
 */
import type { Point } from "./types";

export const TABLE_W = 1000;
export const TABLE_H = 500;
export const BALL_R = 13;

/** The head string: the break is taken from behind it (x ≤ HEAD_X). */
export const HEAD_X = 250;
/** Where the cue ball starts a rack. */
export const HEAD_SPOT = { x: 250, y: 250 } as const;
/** Where the rack's front ball sits, and where the eight goes back if it drops on the break. */
export const FOOT_SPOT = { x: 750, y: 250 } as const;

/** The sim's fixed step: ticks a second. Collisions are found exactly within a tick, so this only sets how finely friction is stepped. */
export const TICK_HZ = 120;

// ---------------------------------------------------------------------------------------------
// Pockets and cushions.
//
// Each pocket is a mouth between two cushion noses, two jaws that run back from the noses into
// the pocket (closing in a little, so the throat is narrower than the mouth), and a capture
// circle behind the mouth. A ball drops the moment its centre enters the capture circle. The
// circle covers the whole throat, so a ball that gets between the jaws always drops; one that
// arrives off line hits a nose or a jaw and rattles out (or in).

/** Corner pockets: how far along each rail from the table's corner the cushion nose stops. The mouth is this × √2 wide (about 2.2 balls). */
const CORNER_NOSE = 40;
/** How far the corner jaws run back into the pocket, and the throat's half-width there. */
const CORNER_DEPTH = 14;
const CORNER_THROAT = 22;
/** The corner's capture circle: its centre this far behind the mouth's middle, and its radius. */
const CORNER_CAPTURE_AT = 18;
const CORNER_CAPTURE_R = 15;

/** Side pockets: the mouth's half-width (the mouth is about 2.3 balls wide). */
const SIDE_MOUTH = 30;
const SIDE_DEPTH = 10;
const SIDE_THROAT = 27;
/** The side's capture circle reaches just to the nose line, so a ball rolling along the rail past the mouth stays up. */
const SIDE_CAPTURE_AT = 16;
const SIDE_CAPTURE_R = 16;

export interface Pocket {
  /** The capture circle: a ball whose centre gets within r of (x, y) drops. */
  x: number;
  y: number;
  r: number;
  /** The middle of the mouth (on the nose line, or for a corner, between its two noses). */
  mx: number;
  my: number;
  /** The way into the pocket from the table (a unit vector). */
  ux: number;
  uy: number;
}

/** A pocket's mouth, axis and the four points of its jaws: noses at ±half, throat at ±throat, depth back. */
interface Mouth {
  pocket: Pocket;
  /** The jaw ends and noses, as [throat on the −p side, nose on −p, nose on +p, throat on +p]. */
  minusThroat: Point;
  minusNose: Point;
  plusNose: Point;
  plusThroat: Point;
}

function mouth(
  mx: number,
  my: number,
  ux: number,
  uy: number,
  half: number,
  depth: number,
  throat: number,
  capAt: number,
  capR: number,
): Mouth {
  // p is u turned a quarter turn: (−uy, ux).
  const px = -uy;
  const py = ux;
  return {
    pocket: { x: mx + ux * capAt, y: my + uy * capAt, r: capR, mx, my, ux, uy },
    minusThroat: { x: mx + ux * depth - px * throat, y: my + uy * depth - py * throat },
    minusNose: { x: mx - px * half, y: my - py * half },
    plusNose: { x: mx + px * half, y: my + py * half },
    plusThroat: { x: mx + ux * depth + px * throat, y: my + uy * depth + py * throat },
  };
}

const D = Math.sqrt(0.5);
const CH = CORNER_NOSE / 2;
const CORNER_HALF = CORNER_NOSE * D;
const MOUTHS: Mouth[] = [
  mouth(CH, CH, -D, -D, CORNER_HALF, CORNER_DEPTH, CORNER_THROAT, CORNER_CAPTURE_AT, CORNER_CAPTURE_R),
  mouth(TABLE_W / 2, 0, 0, -1, SIDE_MOUTH, SIDE_DEPTH, SIDE_THROAT, SIDE_CAPTURE_AT, SIDE_CAPTURE_R),
  mouth(TABLE_W - CH, CH, D, -D, CORNER_HALF, CORNER_DEPTH, CORNER_THROAT, CORNER_CAPTURE_AT, CORNER_CAPTURE_R),
  mouth(CH, TABLE_H - CH, -D, D, CORNER_HALF, CORNER_DEPTH, CORNER_THROAT, CORNER_CAPTURE_AT, CORNER_CAPTURE_R),
  mouth(TABLE_W / 2, TABLE_H, 0, 1, SIDE_MOUTH, SIDE_DEPTH, SIDE_THROAT, SIDE_CAPTURE_AT, SIDE_CAPTURE_R),
  mouth(TABLE_W - CH, TABLE_H - CH, D, D, CORNER_HALF, CORNER_DEPTH, CORNER_THROAT, CORNER_CAPTURE_AT, CORNER_CAPTURE_R),
];

/**
 * The six pockets: 0 top-left, 1 top-middle, 2 top-right, 3 bottom-left, 4 bottom-middle,
 * 5 bottom-right ("top" is y = 0). `x, y, r` is the capture circle (it sits a little behind the
 * mouth, partly off the playing surface): draw the hole a little bigger than it.
 */
export const POCKETS: readonly Pocket[] = MOUTHS.map((m) => m.pocket);

/**
 * A cushion from pocket `from` to pocket `to`: throat, nose, nose, throat. Going round the table
 * clockwise, a cushion always leaves a pocket from the +p side of its mouth (p is the pocket's
 * axis turned a quarter turn) and arrives at the next one's −p side.
 */
function cushion(from: Mouth, to: Mouth): Point[] {
  return [from.plusThroat, from.plusNose, to.minusNose, to.minusThroat];
}

const [TL, TM, TR, BL, BM, BR] = MOUTHS;

/**
 * The cushions, exactly as the sim collides with them: six polylines of four points each,
 * [jaw end, nose, nose, jaw end]. The middle segment is the cushion's nose line, on the edge of
 * the playing surface; the two end segments are the jaws, running back from the nose into the
 * pocket on either side. They go round the table clockwise on screen (y down), starting at the
 * top-left pocket, so the playing surface is always on the right of the direction of travel:
 * top-left (pocket 0 to 1), top-right (1 to 2), right (2 to 5), bottom-right (5 to 4),
 * bottom-left (4 to 3), left (3 to 0). A ball's centre stays at least BALL_R from every segment.
 */
export const CUSHIONS: readonly (readonly Point[])[] = [
  cushion(TL, TM),
  cushion(TM, TR),
  cushion(TR, BR),
  cushion(BR, BM),
  cushion(BM, BL),
  cushion(BL, TL),
];

// ---------------------------------------------------------------------------------------------
// Physics tuning, all in one place. Speeds are table units a second (the table is 1000 long).
//
// Each ball has a velocity v and a roll velocity w: the speed its surface would carry it at if it
// rolled without slipping (from its spin about a horizontal axis). A rolling ball has w = v. While
// they differ the ball slides: cloth friction pulls v and w together (w moves 5/2 as fast, as for
// a solid sphere) until it rolls at (5v + 2w) / 7. A centre-ball hit starts with w = 0 (a stun);
// follow and draw start with w ahead of or against v. A ball's normal speed is swapped at a hit
// but its w isn't, so a cue ball still sliding stops dead, one with topspin rolls on and one with
// backspin comes back. Side spin is one more number, the cue ball's spin about the vertical axis,
// which only does anything at a cushion.

export const PHYS = {
  /** The cue ball's speed for the softest shot and the hardest (see `shotSpeed`). */
  minShot: 280,
  maxShot: 4000,
  /** Sliding friction: how fast a sliding ball's v changes (its w changes 5/2 as fast). */
  slide: 500,
  /** Rolling: a steady deceleration plus a drag in proportion to speed, so fast balls lose speed quickly. */
  roll: 150,
  rollDrag: 0.25,
  /** Below this speed (with no spin left to carry it), a ball stops. */
  stopSpeed: 5,
  /** Ball on ball: the share of the closing speed that comes back. */
  ballBounce: 0.96,
  /** Ball on a cushion's nose: the share of its speed into the cushion that comes back. */
  cushionBounce: 0.75,
  /** Ball on a jaw or a pocket's point: softer, so a ball that clips a jaw tends to die in the mouth. */
  jawBounce: 0.55,
  /** The share of its speed along the cushion a ball keeps. */
  cushionSlip: 0.97,
  /** Follow and draw at full spinY: the cue ball's starting roll velocity, as a share of its speed (1 is a natural roll). */
  spinRoll: 1.25,
  /** Side spin at full spinX: the cue ball's surface speed about the vertical axis, as a share of its speed. */
  sideSpin: 0.8,
  /** At a cushion: the share of the side spin's surface speed taken out as a sideways kick (under 2/7, or it would reverse the spin). */
  sideGrip: 0.25,
  /** ... but never more than this share of the cushion's push back. */
  sideGripMax: 0.4,
  /** How fast side spin dies away on the cloth: the share lost a second. */
  sideDecay: 0.5,
  /** A shot always ends by here: every ball is stopped where it is. */
  maxTicks: 20 * TICK_HZ,
} as const;
