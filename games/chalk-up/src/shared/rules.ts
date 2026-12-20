/**
 * The rules of 8-ball (no called shots), over plain data. They know nothing of the physics: a
 * shot reaches them as a `ShotOutcome`, and they answer with a `Verdict` and an updated `Rack`.
 * A rack is saved as JSON with the room, so everything here works on plain objects and arrays.
 */
import { BALL_R, FOOT_SPOT, HEAD_SPOT, HEAD_X, TABLE_H, TABLE_W } from "./constants";
import {
  CUE,
  EIGHT,
  groupOf,
  otherSide,
  type Balls,
  type Foul,
  type Group,
  type Point,
  type Rack,
  type ShotOutcome,
  type Side,
  type Verdict,
} from "./types";

/** Two balls closer than this overlap. */
const TOUCH = BALL_R * 2;
/** How far past touching a freshly placed ball sits, so rounding never makes it overlap. */
const GAP = 0.05;

interface Region {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

const TABLE_REGION: Region = { minX: BALL_R, maxX: TABLE_W - BALL_R, minY: BALL_R, maxY: TABLE_H - BALL_R };
const KITCHEN_REGION: Region = { ...TABLE_REGION, maxX: HEAD_X };

function cloneBalls(balls: Balls): Balls {
  return balls.map((b) => ({ x: b.x, y: b.y, on: b.on }));
}

export function newRack(balls: Balls, breaker: Side): Rack {
  return {
    balls: cloneBalls(balls),
    turn: breaker,
    breaking: true,
    ballInHand: true,
    solids: null,
    winner: null,
    reason: null,
    shots: 0,
  };
}

export function groupFor(rack: Rack, side: Side): Group | null {
  if (rack.solids === null) return null;
  return rack.solids === side ? "solids" : "stripes";
}

export function remaining(rack: Rack, side: Side): number[] {
  const group = groupFor(rack, side);
  if (group === null) return [];
  const out: number[] = [];
  for (let id = 1; id < rack.balls.length; id++) {
    if (rack.balls[id].on && groupOf(id) === group) out.push(id);
  }
  return out;
}

export function onEight(rack: Rack, side: Side): boolean {
  return rack.solids !== null && remaining(rack, side).length === 0;
}

/**
 * The side may go for the eight. Besides `onEight`, this covers an open table with no group ball
 * left on it (every one went down on the break or on fouls, so groups were never given out): the
 * eight is then the only ball there is, and potting it legally wins rather than losing early.
 */
function shootingAtEight(rack: Rack, side: Side): boolean {
  if (rack.breaking) return false;
  if (rack.solids !== null) return onEight(rack, side);
  return !rack.balls.some((b, id) => b.on && groupOf(id) !== null);
}

export function legalFirstHits(rack: Rack): number[] {
  const objectsOn: number[] = [];
  for (let id = 1; id < rack.balls.length; id++) if (rack.balls[id].on) objectsOn.push(id);
  if (rack.breaking) return objectsOn;
  if (shootingAtEight(rack, rack.turn)) return objectsOn.filter((id) => id === EIGHT);
  if (rack.solids === null) return objectsOn.filter((id) => id !== EIGHT);
  return remaining(rack, rack.turn);
}

function finite(p: Point): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

function inRegion(p: Point, r: Region): boolean {
  return p.x >= r.minX && p.x <= r.maxX && p.y >= r.minY && p.y <= r.maxY;
}

function clampTo(p: Point, r: Region): Point {
  return { x: Math.min(r.maxX, Math.max(r.minX, p.x)), y: Math.min(r.maxY, Math.max(r.minY, p.y)) };
}

/** Ball `self` could sit at p: inside the region and clear of every other ball on the table. */
function isFree(balls: Balls, self: number, p: Point, r: Region): boolean {
  if (!finite(p) || !inRegion(p, r)) return false;
  for (let id = 0; id < balls.length; id++) {
    if (id === self || !balls[id].on) continue;
    if (Math.hypot(balls[id].x - p.x, balls[id].y - p.y) < TOUCH) return false;
  }
  return true;
}

/**
 * The free place for ball `self` nearest to p, within the region. A blocked place's nearest free
 * one is either p pulled inside the region or a point just clear of some ball, so those are the
 * candidates; a grid over the whole region is the fallback for a crowded corner the circles miss.
 */
function nearestFree(balls: Balls, self: number, p: Point, r: Region): Point | null {
  const target = finite(p) ? p : { x: HEAD_SPOT.x, y: HEAD_SPOT.y };
  const start = clampTo(target, r);
  if (isFree(balls, self, start, r)) return start;
  // Cast, so the checks below don't take it as always null: `consider` sets it.
  let best = null as Point | null;
  let bestD = Infinity;
  const consider = (q: Point) => {
    const d = Math.hypot(q.x - target.x, q.y - target.y);
    if (d < bestD && isFree(balls, self, q, r)) {
      best = q;
      bestD = d;
    }
  };
  const STEPS = 72;
  for (let id = 0; id < balls.length; id++) {
    if (id === self || !balls[id].on) continue;
    const b = balls[id];
    const base = Math.atan2(start.y - b.y, start.x - b.x);
    for (let k = 0; k < STEPS; k++) {
      const a = base + (k * 2 * Math.PI) / STEPS;
      consider(clampTo({ x: b.x + Math.cos(a) * (TOUCH + GAP), y: b.y + Math.sin(a) * (TOUCH + GAP) }, r));
    }
  }
  if (best) return best;
  const step = BALL_R / 2;
  for (let x = r.minX; x <= r.maxX; x += step) {
    for (let y = r.minY; y <= r.maxY; y += step) consider({ x, y });
  }
  return best;
}

function cueRegion(rack: Rack): Region {
  return rack.breaking ? KITCHEN_REGION : TABLE_REGION;
}

export function canPlaceCue(rack: Rack, p: Point): boolean {
  return isFree(rack.balls, CUE, p, cueRegion(rack));
}

export function nearestCuePlace(rack: Rack, p: Point): Point {
  const region = cueRegion(rack);
  // Fifteen balls can't fill the area behind the head string, let alone the table, so a place
  // is always found; the head spot is only a last word for a type checker.
  return nearestFree(rack.balls, CUE, p, region) ?? { x: HEAD_SPOT.x, y: HEAD_SPOT.y };
}

export function placeCue(rack: Rack, p: Point): boolean {
  if (!rack.ballInHand || rack.winner !== null || !canPlaceCue(rack, p)) return false;
  rack.balls[CUE] = { x: p.x, y: p.y, on: true };
  return true;
}

/**
 * Where the eight goes back after dropping on the break: the foot spot, or else the first free
 * place on the line from it to the foot cushion, or else the free place nearest the spot.
 */
function respotEight(balls: Balls): Point {
  const spot = { x: FOOT_SPOT.x, y: FOOT_SPOT.y };
  if (isFree(balls, EIGHT, spot, TABLE_REGION)) return spot;
  for (let x = FOOT_SPOT.x; x <= TABLE_REGION.maxX; x += 0.5) {
    const q = { x, y: FOOT_SPOT.y };
    if (isFree(balls, EIGHT, q, TABLE_REGION)) return q;
  }
  return nearestFree(balls, EIGHT, spot, TABLE_REGION) ?? spot;
}

function foulOf(rack: Rack, outcome: ShotOutcome): Foul | null {
  if (outcome.potted.includes(CUE)) return "scratch";
  if (outcome.firstHit === null) return "noHit";
  if (!legalFirstHits(rack).includes(outcome.firstHit)) return "wrongBall";
  if (!outcome.railAfterHit && outcome.potted.length === 0) return "noRail";
  return null;
}

function assertLive(rack: Rack) {
  if (rack.winner !== null) throw new Error("The rack is over");
}

export function judge(rack: Rack, outcome: ShotOutcome): Verdict {
  const side = rack.turn;
  const wasBreak = rack.breaking;
  const foul = foulOf(rack, outcome);
  const objects = outcome.potted.filter((id) => id !== CUE);
  const eightDown = objects.includes(EIGHT);
  const respotted = wasBreak && eightDown;
  const verdict: Verdict = {
    side,
    wasBreak,
    foul,
    potted: respotted ? objects.filter((id) => id !== EIGHT) : objects,
    respotted,
    assigned: null,
    keepsTurn: false,
    winner: null,
    reason: null,
  };

  if (eightDown && !wasBreak) {
    // Potting the eight before you're on it loses whatever else happened, so that reason wins
    // over a foul on the same shot.
    if (!shootingAtEight(rack, side)) verdict.reason = "eightEarly";
    else if (foul) verdict.reason = "eightFoul";
    else verdict.reason = "eight";
    verdict.winner = verdict.reason === "eight" ? side : otherSide(side);
    return verdict;
  }
  if (foul) return verdict;

  if (wasBreak) {
    // An eight that went back still dropped, so it keeps the breaker at the table.
    verdict.keepsTurn = objects.length > 0;
    return verdict;
  }
  if (rack.solids === null) {
    const first = objects.find((id) => groupOf(id) !== null);
    if (first !== undefined) {
      verdict.assigned = groupOf(first);
      verdict.keepsTurn = true;
    }
    return verdict;
  }
  const mine = groupFor(rack, side);
  verdict.keepsTurn = objects.some((id) => groupOf(id) === mine);
  return verdict;
}

export function applyShot(rack: Rack, outcome: ShotOutcome): Verdict {
  assertLive(rack);
  const verdict = judge(rack, outcome);
  const balls = cloneBalls(outcome.balls);
  if (verdict.respotted) {
    const at = respotEight(balls);
    balls[EIGHT] = { x: at.x, y: at.y, on: true };
  }
  rack.balls = balls;
  rack.shots++;
  rack.breaking = false;

  if (verdict.winner !== null) {
    rack.winner = verdict.winner;
    rack.reason = verdict.reason;
    rack.ballInHand = false;
    return verdict;
  }
  if (verdict.assigned) {
    rack.solids = verdict.assigned === "solids" ? verdict.side : otherSide(verdict.side);
  }
  if (!balls[CUE].on) {
    const at = nearestCuePlace(rack, HEAD_SPOT);
    balls[CUE] = { x: at.x, y: at.y, on: true };
  }
  rack.turn = verdict.keepsTurn ? verdict.side : otherSide(verdict.side);
  rack.ballInHand = verdict.foul !== null;
  return verdict;
}

export function applyTimeout(rack: Rack): Verdict {
  assertLive(rack);
  const side = rack.turn;
  const verdict: Verdict = {
    side,
    wasBreak: rack.breaking,
    foul: "timeout",
    potted: [],
    respotted: false,
    assigned: null,
    keepsTurn: false,
    winner: null,
    reason: null,
  };
  rack.turn = otherSide(side);
  rack.ballInHand = true;
  // On the break the cue ball was only ever placed behind the head string, but a rack restored
  // from older state might not hold to that, so it's put somewhere the next breaker may shoot from.
  const cue = rack.balls[CUE];
  if (!cue.on || !canPlaceCue(rack, cue)) {
    const at = nearestCuePlace(rack, cue.on ? cue : HEAD_SPOT);
    rack.balls[CUE] = { x: at.x, y: at.y, on: true };
  }
  return verdict;
}

export function forfeit(rack: Rack, loser: Side): void {
  if (rack.winner !== null) return;
  rack.winner = otherSide(loser);
  rack.reason = "forfeit";
  rack.ballInHand = false;
}
