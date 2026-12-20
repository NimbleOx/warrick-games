import { mulberry32, type Rng } from "@warrick/kit/shared/rng";
import { describe, expect, test } from "vitest";
import { BALL_R, FOOT_SPOT, HEAD_SPOT, HEAD_X, TABLE_H, TABLE_W } from "../src/shared/constants";
import {
  applyShot,
  applyTimeout,
  canPlaceCue,
  forfeit,
  groupFor,
  judge,
  legalFirstHits,
  nearestCuePlace,
  newRack,
  onEight,
  placeCue,
  remaining,
} from "../src/shared/rules";
import {
  BALL_COUNT,
  CUE,
  EIGHT,
  groupOf,
  type Balls,
  type Rack,
  type ShotOutcome,
  type Side,
  type Verdict,
} from "../src/shared/types";

const SOLIDS = [1, 2, 3, 4, 5, 6, 7];
const STRIPES = [9, 10, 11, 12, 13, 14, 15];

/** The balls racked as for a break: the cue ball on the head spot, the eight in the middle. */
function racked(): Balls {
  const order = [1, 9, 2, 10, 8, 3, 11, 4, 12, 5, 13, 6, 14, 7, 15];
  const balls: Balls = [{ x: HEAD_SPOT.x, y: HEAD_SPOT.y, on: true }];
  const dx = Math.sqrt(3) * (BALL_R + 0.1);
  let k = 0;
  for (let row = 0; row < 5; row++) {
    for (let i = 0; i <= row; i++) {
      const id = order[k++];
      balls[id] = { x: FOOT_SPOT.x + row * dx, y: FOOT_SPOT.y + (i - row / 2) * 2 * (BALL_R + 0.1), on: true };
    }
  }
  return balls;
}

/** Balls spread well apart: the cue ball and the listed object balls on, the rest down. */
function spread(on: number[]): Balls {
  const balls: Balls = [{ x: 120, y: 250, on: true }];
  for (let id = 1; id < BALL_COUNT; id++) {
    balls[id] = { x: 320 + (id % 8) * 80, y: 100 + Math.floor(id / 8) * 250, on: on.includes(id) };
  }
  return balls;
}

/** A rack in play (not the break), side 0 to shoot. */
function inPlay(opts: { on?: number[]; solids?: Side | null; turn?: Side } = {}): Rack {
  const on = opts.on ?? [...SOLIDS, EIGHT, ...STRIPES];
  return { ...newRack(spread(on), 0), breaking: false, ballInHand: false, solids: opts.solids ?? null, turn: opts.turn ?? 0 };
}

function shot(rack: Rack, firstHit: number | null, potted: number[] = [], railAfterHit = true): ShotOutcome {
  const balls = rack.balls.map((b) => ({ ...b }));
  for (const id of potted) balls[id].on = false;
  return { balls, ticks: 100, firstHit, potted, pockets: potted.map(() => 0), railAfterHit };
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

interface Case {
  name: string;
  rack: () => Rack;
  outcome: (r: Rack) => ShotOutcome;
  want: Partial<Verdict>;
}

const breakRack = () => newRack(racked(), 0);

const cases: Case[] = [
  // The break.
  {
    name: "break, nothing potted",
    rack: breakRack,
    outcome: (r) => shot(r, 1),
    want: { wasBreak: true, foul: null, potted: [], keepsTurn: false, assigned: null },
  },
  {
    name: "break, a ball down: shoot again, the table stays open",
    rack: breakRack,
    outcome: (r) => shot(r, 1, [3, 12]),
    want: { foul: null, potted: [3, 12], keepsTurn: true, assigned: null },
  },
  {
    name: "break, any ball may be hit first (a stripe)",
    rack: breakRack,
    outcome: (r) => shot(r, 15, [], true),
    want: { foul: null },
  },
  {
    name: "break, the eight may be hit first",
    rack: breakRack,
    outcome: (r) => shot(r, EIGHT),
    want: { foul: null },
  },
  {
    name: "break scratch: a foul, the potted balls stay down",
    rack: breakRack,
    outcome: (r) => shot(r, 1, [4, CUE]),
    want: { foul: "scratch", potted: [4], keepsTurn: false },
  },
  {
    name: "break, nothing reaches a cushion",
    rack: breakRack,
    outcome: (r) => shot(r, 1, [], false),
    want: { foul: "noRail" },
  },
  {
    name: "eight on the break: respotted, not a win, and it keeps the breaker shooting",
    rack: breakRack,
    outcome: (r) => shot(r, 1, [EIGHT]),
    want: { foul: null, respotted: true, potted: [], keepsTurn: true, winner: null, reason: null },
  },
  {
    name: "eight on the break with a scratch: respotted, not a loss, a foul",
    rack: breakRack,
    outcome: (r) => shot(r, 1, [EIGHT, 5, CUE]),
    want: { foul: "scratch", respotted: true, potted: [5], keepsTurn: false, winner: null, reason: null },
  },

  // Fouls, and their precedence.
  { name: "noHit", rack: () => inPlay(), outcome: (r) => shot(r, null, [], true), want: { foul: "noHit" } },
  {
    name: "scratch beats noHit",
    rack: () => inPlay(),
    outcome: (r) => shot(r, null, [CUE], true),
    want: { foul: "scratch", potted: [] },
  },
  {
    name: "scratch beats wrongBall",
    rack: () => inPlay({ solids: 0 }),
    outcome: (r) => shot(r, 9, [CUE]),
    want: { foul: "scratch" },
  },
  {
    name: "wrongBall beats noRail",
    rack: () => inPlay({ solids: 0 }),
    outcome: (r) => shot(r, 9, [], false),
    want: { foul: "wrongBall" },
  },
  {
    name: "noRail: nothing potted, nothing reached a cushion",
    rack: () => inPlay({ solids: 0 }),
    outcome: (r) => shot(r, 2, [], false),
    want: { foul: "noRail", keepsTurn: false },
  },
  {
    name: "no rail but a ball potted is no foul",
    rack: () => inPlay({ solids: 0 }),
    outcome: (r) => shot(r, 2, [2], false),
    want: { foul: null, keepsTurn: true },
  },
  {
    name: "own ball potted on a foul stays down but doesn't keep the turn",
    rack: () => inPlay({ solids: 0 }),
    outcome: (r) => shot(r, 9, [2]),
    want: { foul: "wrongBall", potted: [2], keepsTurn: false },
  },

  // Open table.
  {
    name: "open table: the first group ball potted assigns, though both kinds drop",
    rack: () => inPlay(),
    outcome: (r) => shot(r, 3, [11, 3, 4]),
    want: { foul: null, assigned: "stripes", keepsTurn: true, potted: [11, 3, 4] },
  },
  {
    name: "open table: any group ball may be hit first",
    rack: () => inPlay(),
    outcome: (r) => shot(r, 13, [2]),
    want: { foul: null, assigned: "solids", keepsTurn: true },
  },
  {
    name: "open table: the eight first is a foul",
    rack: () => inPlay(),
    outcome: (r) => shot(r, EIGHT),
    want: { foul: "wrongBall" },
  },
  {
    name: "open table: a foul never assigns",
    rack: () => inPlay(),
    outcome: (r) => shot(r, 3, [3, CUE]),
    want: { foul: "scratch", assigned: null, potted: [3] },
  },
  {
    name: "open table: nothing potted passes the turn",
    rack: () => inPlay(),
    outcome: (r) => shot(r, 3),
    want: { foul: null, assigned: null, keepsTurn: false },
  },
  {
    name: "open table: the eight potted loses early",
    rack: () => inPlay(),
    outcome: (r) => shot(r, 3, [3, EIGHT]),
    want: { winner: 1, reason: "eightEarly", assigned: null, keepsTurn: false },
  },

  // Groups assigned.
  {
    name: "opponent's ball potted alone passes the turn, no foul",
    rack: () => inPlay({ solids: 0 }),
    outcome: (r) => shot(r, 2, [10]),
    want: { foul: null, potted: [10], keepsTurn: false },
  },
  {
    name: "own and opponent's balls together keep the turn",
    rack: () => inPlay({ solids: 0 }),
    outcome: (r) => shot(r, 2, [10, 2]),
    want: { foul: null, potted: [10, 2], keepsTurn: true },
  },
  {
    name: "stripes shooter must hit a stripe",
    rack: () => inPlay({ solids: 1 }),
    outcome: (r) => shot(r, 2),
    want: { foul: "wrongBall" },
  },
  {
    name: "the eight first while group balls remain",
    rack: () => inPlay({ solids: 0 }),
    outcome: (r) => shot(r, EIGHT),
    want: { foul: "wrongBall" },
  },
  {
    name: "last group ball and the eight on one shot loses early",
    rack: () => inPlay({ solids: 0, on: [7, EIGHT, ...STRIPES] }),
    outcome: (r) => shot(r, 7, [7, EIGHT]),
    want: { winner: 1, reason: "eightEarly", foul: null },
  },
  {
    name: "last group ball down keeps the turn",
    rack: () => inPlay({ solids: 0, on: [7, EIGHT, ...STRIPES] }),
    outcome: (r) => shot(r, 7, [7]),
    want: { keepsTurn: true, foul: null },
  },

  // On the eight.
  {
    name: "a legal eight wins",
    rack: () => inPlay({ solids: 0, on: [EIGHT, 9, 10] }),
    outcome: (r) => shot(r, EIGHT, [EIGHT]),
    want: { foul: null, winner: 0, reason: "eight", keepsTurn: false, potted: [EIGHT] },
  },
  {
    name: "a legal eight wins for side 1 too",
    rack: () => inPlay({ solids: 0, turn: 1, on: [EIGHT, 3] }),
    outcome: (r) => shot(r, EIGHT, [EIGHT]),
    want: { winner: 1, reason: "eight" },
  },
  {
    name: "the eight with a scratch loses",
    rack: () => inPlay({ solids: 0, on: [EIGHT, 9] }),
    outcome: (r) => shot(r, EIGHT, [EIGHT, CUE]),
    want: { foul: "scratch", winner: 1, reason: "eightFoul" },
  },
  {
    name: "the eight with the wrong ball first loses",
    rack: () => inPlay({ solids: 0, on: [EIGHT, 9] }),
    outcome: (r) => shot(r, 9, [EIGHT]),
    want: { foul: "wrongBall", winner: 1, reason: "eightFoul" },
  },
  {
    name: "a scratch on the eight that doesn't pot it is only a foul",
    rack: () => inPlay({ solids: 0, on: [EIGHT, 9] }),
    outcome: (r) => shot(r, EIGHT, [CUE]),
    want: { foul: "scratch", winner: null, reason: null },
  },
  {
    name: "on the eight, a group ball first is a foul",
    rack: () => inPlay({ solids: 0, on: [EIGHT, 9] }),
    outcome: (r) => shot(r, 9, [9]),
    want: { foul: "wrongBall" },
  },
  {
    name: "the eight early and with a scratch reads as early",
    rack: () => inPlay({ solids: 0 }),
    outcome: (r) => shot(r, 1, [EIGHT, CUE]),
    want: { foul: "scratch", winner: 1, reason: "eightEarly" },
  },
  {
    name: "an open table with no group ball left: the eight is the ball",
    rack: () => inPlay({ on: [EIGHT] }),
    outcome: (r) => shot(r, EIGHT, [EIGHT]),
    want: { foul: null, winner: 0, reason: "eight" },
  },
];

describe("judge", () => {
  test.each(cases)("$name", ({ rack, outcome, want }) => {
    const r = rack();
    const o = outcome(r);
    const before = clone(r);
    const beforeO = clone(o);
    const v = judge(r, o);
    expect(v).toMatchObject(want);
    expect(v.side).toBe(r.turn);
    // Judging changes nothing.
    expect(r).toEqual(before);
    expect(o).toEqual(beforeO);
    // And applying it gives the same verdict.
    expect(applyShot(clone(r), clone(o))).toEqual(v);
  });
});

describe("the rack's helpers", () => {
  test("a new rack", () => {
    const r = newRack(racked(), 1);
    expect(r).toMatchObject({ turn: 1, breaking: true, ballInHand: true, solids: null, winner: null, reason: null, shots: 0 });
    expect(r.balls).toHaveLength(BALL_COUNT);
  });

  test("groups, remaining and on the eight", () => {
    const open = inPlay();
    expect(groupFor(open, 0)).toBeNull();
    expect(remaining(open, 0)).toEqual([]);
    expect(onEight(open, 0)).toBe(false);

    const r = inPlay({ solids: 1, on: [3, EIGHT, 9, 15] });
    expect(groupFor(r, 1)).toBe("solids");
    expect(groupFor(r, 0)).toBe("stripes");
    expect(remaining(r, 1)).toEqual([3]);
    expect(remaining(r, 0)).toEqual([9, 15]);
    expect(onEight(r, 0)).toBe(false);
    const cleared = inPlay({ solids: 1, on: [EIGHT, 9] });
    expect(onEight(cleared, 1)).toBe(true);
  });

  test("legal first hits", () => {
    expect(legalFirstHits(breakRack())).toHaveLength(15);
    expect(legalFirstHits(inPlay())).toEqual([...SOLIDS, ...STRIPES]);
    expect(legalFirstHits(inPlay({ solids: 0, on: [2, 5, EIGHT, 9] }))).toEqual([2, 5]);
    expect(legalFirstHits(inPlay({ solids: 0, turn: 1, on: [2, 5, EIGHT, 9] }))).toEqual([9]);
    expect(legalFirstHits(inPlay({ solids: 0, on: [EIGHT, 9] }))).toEqual([EIGHT]);
  });
});

describe("applyShot", () => {
  test("the break counts, ends the break and passes the turn", () => {
    const r = breakRack();
    applyShot(r, shot(r, 1));
    expect(r).toMatchObject({ shots: 1, breaking: false, turn: 1, ballInHand: false, solids: null });
  });

  test("a break pot keeps the turn and the table open", () => {
    const r = breakRack();
    applyShot(r, shot(r, 1, [2, 9]));
    expect(r).toMatchObject({ turn: 0, solids: null, ballInHand: false });
    expect(r.balls[2].on).toBe(false);
  });

  test("a break scratch: the cue ball on the head spot, ball in hand anywhere for the other side", () => {
    const r = breakRack();
    applyShot(r, shot(r, 1, [CUE]));
    expect(r).toMatchObject({ turn: 1, ballInHand: true, breaking: false });
    expect(r.balls[CUE]).toEqual({ x: HEAD_SPOT.x, y: HEAD_SPOT.y, on: true });
    expect(placeCue(r, { x: 600, y: 60 })).toBe(true);
  });

  test("the eight on the break goes back on the foot spot", () => {
    const r = newRack(spread([1, EIGHT]), 0);
    const o = shot(r, 1, [EIGHT]);
    o.balls[EIGHT] = { x: 0, y: 0, on: false };
    applyShot(r, o);
    expect(r.balls[EIGHT]).toEqual({ x: FOOT_SPOT.x, y: FOOT_SPOT.y, on: true });
    expect(r.winner).toBeNull();
  });

  test("the eight on the break, the foot spot covered: along the line to the foot cushion", () => {
    const r = newRack(spread([1, 2]), 0);
    const o = shot(r, 1, [EIGHT, CUE]);
    o.balls[2] = { x: FOOT_SPOT.x, y: FOOT_SPOT.y, on: true };
    const v = applyShot(r, o);
    expect(v).toMatchObject({ respotted: true, foul: "scratch", winner: null });
    const e = r.balls[EIGHT];
    expect(e.on).toBe(true);
    expect(e.y).toBe(FOOT_SPOT.y);
    expect(e.x).toBeGreaterThanOrEqual(FOOT_SPOT.x + 2 * BALL_R);
    expect(e.x).toBeLessThan(FOOT_SPOT.x + 2 * BALL_R + 1);
    expect(r).toMatchObject({ turn: 1, ballInHand: true });
    expect(r.balls[CUE].on).toBe(true);
  });

  test("the eight on the break, the whole line covered: the nearest free place", () => {
    const r = newRack(spread([]), 0);
    const o = shot(r, 1, [EIGHT]);
    // A row of balls from the foot spot to the foot cushion.
    const ids = [1, 2, 3, 4, 5, 6, 7, 9, 10, 11];
    ids.forEach((id, i) => (o.balls[id] = { x: FOOT_SPOT.x + i * 2 * BALL_R, y: FOOT_SPOT.y, on: true }));
    applyShot(r, o);
    const e = r.balls[EIGHT];
    expect(e.on).toBe(true);
    for (let id = 0; id < BALL_COUNT; id++) {
      if (id === EIGHT || !r.balls[id].on) continue;
      expect(Math.hypot(r.balls[id].x - e.x, r.balls[id].y - e.y)).toBeGreaterThanOrEqual(2 * BALL_R);
    }
    expect(Math.hypot(e.x - FOOT_SPOT.x, e.y - FOOT_SPOT.y)).toBeLessThan(3 * BALL_R);
  });

  test("open-table assignment sets solids for the shooter", () => {
    const r = inPlay({ turn: 1 });
    applyShot(r, shot(r, 4, [4]));
    expect(r).toMatchObject({ solids: 1, turn: 1 });
    const s = inPlay({ turn: 1 });
    applyShot(s, shot(s, 4, [12]));
    expect(s).toMatchObject({ solids: 0, turn: 1 });
  });

  test("a foul gives the other side ball in hand where the cue ball lies", () => {
    const r = inPlay({ solids: 0 });
    const o = shot(r, 9);
    o.balls[CUE] = { x: 400, y: 300, on: true };
    applyShot(r, o);
    expect(r).toMatchObject({ turn: 1, ballInHand: true });
    expect(r.balls[CUE]).toEqual({ x: 400, y: 300, on: true });
  });

  test("a scratch with the head spot covered puts the cue ball next to it", () => {
    const r = inPlay({ solids: 0 });
    const o = shot(r, 2, [CUE]);
    o.balls[3] = { x: HEAD_SPOT.x, y: HEAD_SPOT.y, on: true };
    applyShot(r, o);
    const c = r.balls[CUE];
    expect(c.on).toBe(true);
    expect(canPlaceCue(r, c)).toBe(true);
    expect(Math.hypot(c.x - HEAD_SPOT.x, c.y - HEAD_SPOT.y)).toBeLessThan(2 * BALL_R + 1);
    expect(r).toMatchObject({ turn: 1, ballInHand: true });
  });

  test("a legal eight ends the rack", () => {
    const r = inPlay({ solids: 0, on: [EIGHT, 9] });
    applyShot(r, shot(r, EIGHT, [EIGHT]));
    expect(r).toMatchObject({ winner: 0, reason: "eight", ballInHand: false, shots: 1 });
    expect(() => applyShot(r, shot(r, 9))).toThrow();
    expect(() => applyTimeout(r)).toThrow();
  });

  test("a scratch on the eight after clearing loses", () => {
    const r = inPlay({ solids: 1, turn: 1, on: [EIGHT, 9] });
    applyShot(r, shot(r, EIGHT, [EIGHT, CUE]));
    expect(r).toMatchObject({ winner: 0, reason: "eightFoul" });
  });
});

describe("timeouts", () => {
  test("off the break: a foul, the turn passes with ball in hand, not a shot", () => {
    const r = inPlay({ solids: 0 });
    const v = applyTimeout(r);
    expect(v).toMatchObject({ side: 0, foul: "timeout", wasBreak: false, keepsTurn: false, potted: [] });
    expect(r).toMatchObject({ turn: 1, ballInHand: true, shots: 0, breaking: false, solids: 0 });
  });

  test("on the break: the other side breaks, from behind the head string", () => {
    const r = breakRack();
    placeCue(r, { x: 100, y: 100 });
    const v = applyTimeout(r);
    expect(v).toMatchObject({ side: 0, foul: "timeout", wasBreak: true });
    expect(r).toMatchObject({ turn: 1, ballInHand: true, breaking: true, shots: 0 });
    expect(r.balls[CUE]).toEqual({ x: 100, y: 100, on: true });
    expect(placeCue(r, { x: 500, y: 250 })).toBe(false);
    expect(placeCue(r, { x: 200, y: 400 })).toBe(true);
  });
});

describe("forfeit", () => {
  test("the other side wins", () => {
    const r = inPlay();
    forfeit(r, 0);
    expect(r).toMatchObject({ winner: 1, reason: "forfeit" });
    forfeit(r, 1);
    expect(r).toMatchObject({ winner: 1, reason: "forfeit" });
  });
});

/** Object balls at random places, none overlapping, some of them down. */
function randomLayout(rng: Rng): Balls {
  const balls: Balls = [];
  for (let id = 0; id < BALL_COUNT; id++) {
    for (let tries = 0; ; tries++) {
      const p = { x: BALL_R + rng() * (TABLE_W - 2 * BALL_R), y: BALL_R + rng() * (TABLE_H - 2 * BALL_R) };
      const clear = balls.every((b) => !b.on || Math.hypot(b.x - p.x, b.y - p.y) >= 2 * BALL_R);
      if (clear || tries > 200) {
        balls[id] = { ...p, on: clear && (id === CUE || rng() < 0.8) };
        break;
      }
    }
  }
  return balls;
}

/** Packs balls into the kitchen, to crowd the place the cue ball must go on the break. */
function crowdedKitchen(rng: Rng): Balls {
  const balls = randomLayout(rng);
  for (let id = 1; id < BALL_COUNT; id++) {
    balls[id] = { x: BALL_R + rng() * (HEAD_X + BALL_R), y: BALL_R + rng() * (TABLE_H - 2 * BALL_R), on: true };
  }
  return balls;
}

describe("placing the cue ball", () => {
  test("canPlaceCue: cushions, other balls, the head string", () => {
    const r = inPlay({ on: [1] });
    expect(canPlaceCue(r, { x: BALL_R, y: BALL_R })).toBe(true);
    expect(canPlaceCue(r, { x: BALL_R - 0.01, y: 200 })).toBe(false);
    expect(canPlaceCue(r, { x: 500, y: TABLE_H - BALL_R + 0.01 })).toBe(false);
    const b = r.balls[1];
    expect(canPlaceCue(r, { x: b.x + 2 * BALL_R - 0.01, y: b.y })).toBe(false);
    expect(canPlaceCue(r, { x: b.x + 2 * BALL_R, y: b.y })).toBe(true);
    expect(canPlaceCue(r, { x: NaN, y: 100 })).toBe(false);
    const br = breakRack();
    expect(canPlaceCue(br, { x: HEAD_X, y: 100 })).toBe(true);
    expect(canPlaceCue(br, { x: HEAD_X + 0.01, y: 100 })).toBe(false);
  });

  test("placeCue needs ball in hand", () => {
    const r = inPlay();
    expect(placeCue(r, { x: 100, y: 100 })).toBe(false);
    r.ballInHand = true;
    expect(placeCue(r, { x: 100, y: 100 })).toBe(true);
    expect(r.balls[CUE]).toEqual({ x: 100, y: 100, on: true });
  });

  test("nearestCuePlace keeps a legal place and finds a close one for an illegal one", () => {
    const r = inPlay({ on: [1] });
    r.ballInHand = true;
    expect(nearestCuePlace(r, { x: 100, y: 100 })).toEqual({ x: 100, y: 100 });
    expect(nearestCuePlace(r, { x: -50, y: 100 })).toEqual({ x: BALL_R, y: 100 });
    const b = r.balls[1];
    const p = nearestCuePlace(r, { x: b.x + 1, y: b.y });
    expect(canPlaceCue(r, p)).toBe(true);
    expect(Math.hypot(p.x - b.x, p.y - b.y)).toBeLessThan(2 * BALL_R + 0.5);
    const br = breakRack();
    expect(nearestCuePlace(br, { x: 600, y: 120 })).toEqual({ x: HEAD_X, y: 120 });
  });

  test("nearestCuePlace is always legal, over many random layouts, on the break and off it", () => {
    const rng = mulberry32(1234);
    for (let i = 0; i < 1500; i++) {
      const balls = i % 3 === 2 ? crowdedKitchen(rng) : randomLayout(rng);
      const r: Rack = { ...newRack(balls, 0), breaking: i % 2 === 0 };
      const target = { x: -100 + rng() * (TABLE_W + 200), y: -100 + rng() * (TABLE_H + 200) };
      const p = nearestCuePlace(r, target);
      expect(canPlaceCue(r, p), `layout ${i}`).toBe(true);
      // Aiming at a free ball's own place never moves far from where it was asked.
      const legal = canPlaceCue(r, target);
      if (legal) expect(p).toEqual(target);
    }
  });
});

describe("a seeded random walk through many racks", () => {
  /** A plausible outcome: a few balls move, some drop (the cue ball sometimes), maybe a foul. */
  function randomOutcome(rng: Rng, rack: Rack): ShotOutcome {
    const onIds = rack.balls.map((b, id) => (b.on && id !== CUE ? id : -1)).filter((id) => id >= 0);
    const legal = legalFirstHits(rack);
    const roll = rng();
    const firstHit =
      roll < 0.05
        ? null
        : roll < 0.8 && legal.length
          ? legal[Math.floor(rng() * legal.length)]
          : (onIds[Math.floor(rng() * onIds.length)] ?? null);
    const potted: number[] = [];
    for (const id of onIds) if (rng() < (rack.breaking ? 0.12 : 0.1)) potted.push(id);
    for (let i = potted.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [potted[i], potted[j]] = [potted[j], potted[i]];
    }
    if (rng() < 0.08) potted.splice(Math.floor(rng() * (potted.length + 1)), 0, CUE);
    const balls = rack.balls.map((b) => ({ ...b }));
    for (const id of potted) balls[id] = { x: 0, y: 0, on: false };
    for (let id = 0; id < BALL_COUNT; id++) {
      if (!balls[id].on || rng() < 0.6) continue;
      const p = { x: BALL_R + rng() * (TABLE_W - 2 * BALL_R), y: BALL_R + rng() * (TABLE_H - 2 * BALL_R) };
      if (balls.every((b, j) => j === id || !b.on || Math.hypot(b.x - p.x, b.y - p.y) >= 2 * BALL_R))
        balls[id] = { ...p, on: true };
    }
    return { balls, ticks: 50, firstHit, potted, pockets: potted.map(() => Math.floor(rng() * 6)), railAfterHit: rng() < 0.85 };
  }

  test("the rack stays consistent", () => {
    const rng = mulberry32(99);
    let shotsSeen = 0;
    const reasons = new Set<string>();
    for (let game = 0; game < 400; game++) {
      const rack = newRack(racked(), (game % 2) as Side);
      let solidsWas: Side | null = null;
      for (let step = 0; step < 200 && rack.winner === null; step++) {
        const before = clone(rack);
        if (rack.ballInHand && rng() < 0.5) {
          const p = nearestCuePlace(rack, { x: rng() * TABLE_W, y: rng() * TABLE_H });
          expect(placeCue(rack, p)).toBe(true);
        }
        let v: Verdict;
        if (rng() < 0.05) {
          v = applyTimeout(rack);
          expect(rack.shots).toBe(before.shots);
          expect(rack.breaking).toBe(before.breaking);
        } else {
          const o = randomOutcome(rng, rack);
          const oCopy = clone(o);
          const judged = judge(rack, o);
          v = applyShot(rack, o);
          expect(v).toEqual(judged);
          expect(o).toEqual(oCopy);
          expect(rack.shots).toBe(before.shots + 1);
          expect(rack.breaking).toBe(false);
          shotsSeen++;
          // A potted ball never comes back, except the eight on the break.
          for (let id = 1; id < BALL_COUNT; id++) {
            if (!before.balls[id].on && rack.balls[id].on) throw new Error(`ball ${id} came back`);
            if (before.balls[id].on && !rack.balls[id].on) {
              expect(o.potted).toContain(id);
            }
          }
          if (v.respotted) expect(before.breaking && rack.balls[EIGHT].on).toBe(true);
          expect(v.potted).not.toContain(CUE);
          if (v.foul === "scratch" && rack.winner === null) {
            expect(canPlaceCue(rack, rack.balls[CUE])).toBe(true);
          }
        }
        expect(v.side).toBe(before.turn);
        if (v.foul || v.winner !== null) expect(v.keepsTurn).toBe(false);
        expect(rack.balls).toHaveLength(BALL_COUNT);
        expect(rack.winner === null).toBe(rack.reason === null);
        expect(v.winner === null).toBe(v.reason === null);
        if (rack.winner === null) {
          expect(rack.balls[CUE].on).toBe(true);
          expect(rack.turn).toBe(v.keepsTurn ? v.side : 1 - v.side);
          expect(rack.ballInHand).toBe(v.foul !== null);
        } else {
          reasons.add(rack.reason!);
        }
        if (solidsWas !== null) expect(rack.solids).toBe(solidsWas);
        solidsWas = rack.solids;
        // A group, once given, matches what's on the table.
        if (rack.solids !== null) {
          for (const id of remaining(rack, rack.solids)) expect(groupOf(id)).toBe("solids");
        }
      }
    }
    expect(shotsSeen).toBeGreaterThan(2000);
    // The walk reached every way a rack can end at the table.
    expect([...reasons].sort()).toEqual(["eight", "eightEarly", "eightFoul"]);
  });
});
