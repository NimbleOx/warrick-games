import { PI } from "@warrick/kit/shared/dmath";
import { describe, expect, test } from "vitest";
import { COUNTDOWN_TICKS, FINISH_COUNTDOWN_TICKS, LINGER_TICKS, RESPAWN_TICKS, ROUND_CAP_TICKS } from "../src/shared/constants";
import type { Builder, Course } from "../src/shared/course";
import { frameOf, readFrame, roundRows, runnerToNumbers } from "../src/shared/protocol";
import {
  DIVE,
  DONE,
  DOWN,
  EV_BOUNCE,
  EV_BUMP,
  EV_CHECKPOINT,
  EV_FALL,
  EV_FINISH,
  EV_GO,
  EV_JUMP,
  EV_KNOCK,
  EV_OVER,
  EV_RESPAWN,
  EV_SHOVE,
  IN_DIVE,
  IN_JUMP,
  IN_LEFT,
  IN_RIGHT,
  OUT,
  R,
  RISE,
  TUNE,
  UP,
  isDone,
  isOver,
  newWorld,
  onGround,
  standings,
  stepWorld,
  type Runner,
  type World,
} from "../src/shared/sim";
import { layout, ofKind, run, started } from "./helpers";

/** A long flat deck after the join (which ends at x = 920). */
const FLAT = layout((b) => b.flat(2000));
/** Where a hand-laid section starts. */
const X0 = 920;

function put(w: World, slot: number, x: number, y = -R): Runner {
  const r = w.runners[slot]!;
  r.x = x;
  r.y = y;
  r.vx = r.vy = 0;
  r.far = x;
  return r;
}

/** One runner on `course`, standing at `x`. */
function one(course: Course, x: number): { w: World; r: Runner } {
  const w = started(course);
  return { w, r: put(w, 0, x) };
}

describe("running, jumping and diving", () => {
  test("a runner stands still on the deck, and runs up to speed and stops", () => {
    const { w, r } = one(FLAT, 1000);
    run(w, 60);
    expect(r.x).toBeCloseTo(1000, 3);
    expect(r.y).toBeCloseTo(-R, 3);
    expect(onGround(r)).toBe(true);

    run(w, 30, [IN_RIGHT]);
    expect(r.vx).toBeCloseTo(TUNE.run, 3);
    expect(r.face).toBe(1);
    run(w, 30);
    expect(r.vx).toBe(0);
    run(w, 30, [IN_LEFT]);
    expect(r.vx).toBeCloseTo(-TUNE.run, 3);
    expect(r.face).toBe(-1);
  });

  test("a held jump goes higher and further than a tap, and there's no jumping in the air", () => {
    const jump = (hold: number) => {
      const { w, r } = one(FLAT, 1000);
      run(w, 30, [IN_RIGHT]);
      const x0 = r.x;
      let top = 0;
      const events = run(w, 1, [IN_RIGHT | IN_JUMP]);
      for (let i = 1; i < 90 && (i < 3 || !onGround(r)); i++) {
        // Letting go and pressing again in the air does nothing.
        const again = i > hold + 2 && i % 2 ? IN_JUMP : 0;
        events.push(...run(w, 1, [IN_RIGHT | (i < hold ? IN_JUMP : again)]));
        top = Math.max(top, -r.y - R);
      }
      return { dist: r.x - x0, top, jumps: ofKind(events, EV_JUMP).length };
    };
    const tap = jump(3);
    const full = jump(60);
    expect(tap.jumps).toBe(1);
    expect(full.jumps).toBe(1);
    expect(full.top).toBeGreaterThan(95);
    expect(full.top).toBeLessThan(110);
    expect(tap.top).toBeLessThan(full.top - 30);
    expect(full.dist).toBeGreaterThan(175);
    expect(full.dist).toBeLessThan(200);
    expect(tap.dist).toBeLessThan(full.dist - 40);
  });

  test("a jump pressed just before landing, or just after running off an edge, still works", () => {
    // Pressed in the air a few ticks before the ground: it jumps on landing.
    const a = one(FLAT, 1000);
    put(a.w, 0, 1000, -R - 5);
    a.r.coy = 0;
    const early = run(a.w, 1, [IN_JUMP]);
    early.push(...run(a.w, 12, []));
    expect(ofKind(early, EV_JUMP)).toHaveLength(1);

    // Off the end of a deck: a few ticks of grace.
    const edge = layout((b) => {
      b.pit(400);
      b.flat(400);
    });
    const c = one(edge, X0 - 12);
    run(c.w, 8, [IN_RIGHT]);
    expect(c.r.x).toBeGreaterThan(X0 + TUNE.ledge);
    expect(onGround(c.r)).toBe(false);
    expect(ofKind(run(c.w, 1, [IN_RIGHT | IN_JUMP]), EV_JUMP)).toHaveLength(1);
  });

  test("a dive throws the runner forward, slides, and gets back up", () => {
    const { w, r } = one(FLAT, 1000);
    run(w, 30, [IN_RIGHT]);
    const x0 = r.x;
    run(w, 1, [IN_RIGHT | IN_DIVE]);
    expect(r.mode).toBe(DIVE);
    expect(r.vx).toBeGreaterThanOrEqual(TUNE.diveVx);
    const modes = new Set<number>();
    for (let i = 0; i < 120 && r.mode !== UP; i++) {
      // Nothing steers a dive.
      run(w, 1, [IN_LEFT | IN_JUMP]);
      modes.add(r.mode);
    }
    expect(modes.has(RISE)).toBe(true);
    expect(r.mode).toBe(UP);
    expect(r.x - x0).toBeGreaterThan(200);
  });
});

describe("the course's pieces", () => {
  test("falling into a pit puts the runner back at the last checkpoint", () => {
    const pit = layout((b) => {
      b.pit(500);
      b.flat(300);
    });
    const { w, r } = one(pit, 700);
    const events = run(w, 120, [IN_RIGHT]);
    expect(ofKind(events, EV_CHECKPOINT)[0]).toEqual([EV_CHECKPOINT, 0, 1]);
    expect(ofKind(events, EV_FALL)).toHaveLength(1);
    expect(r.mode).toBe(OUT);
    const more = run(w, RESPAWN_TICKS + 2);
    expect(ofKind(more, EV_RESPAWN)[0]).toEqual([EV_RESPAWN, 0, 1]);
    expect(r.mode).toBe(UP);
    expect(Math.abs(r.x - pit.checkpoints[1].x)).toBeLessThan(40);
    expect(r.safe).toBeGreaterThan(0);
    // It lands on the deck and can go again.
    run(w, 40);
    expect(onGround(r)).toBe(true);
    expect(r.far).toBeGreaterThan(X0);
  });

  test("a swinging hammer knocks a runner over, and they get up again", () => {
    const hammer = (b: Builder) => {
      b.bar({ px: b.x + 400, py: -300, from: 150, to: 250, head: 32, a0: PI / 2, amp: 1.15, period: 150, look: "hammer" });
      b.flat(900);
    };
    const { w, r } = one(layout(hammer), X0 + 400);
    const events = run(w, 150);
    const knock = ofKind(events, EV_KNOCK);
    expect(knock.length).toBeGreaterThan(0);
    expect(knock[0][1]).toBe(0);
    expect(Math.abs(r.x - (X0 + 400))).toBeGreaterThan(30);
    // Out of its way, they're up within a few seconds, on their own.
    put(w, 0, X0 + 800);
    for (let i = 0; i < 400 && r.mode !== UP; i++) run(w, 1);
    expect(r.mode).toBe(UP);
  });

  test("a tumbling runner is under nobody's control", () => {
    const { w, r } = one(FLAT, 1500);
    r.mode = DOWN;
    r.vx = 500;
    r.vy = -300;
    const events = run(w, 30, [IN_LEFT | IN_JUMP | IN_DIVE]);
    expect(ofKind(events, EV_JUMP)).toHaveLength(0);
    expect(r.mode).toBe(DOWN);
    expect(r.x).toBeGreaterThan(1600);
  });

  test("walking into a bar that's hardly moving doesn't knock anyone over", () => {
    const pole = (b: Builder) => {
      b.bar({ px: b.x + 300, py: -30, from: -118, to: 118, a0: PI / 2, period: 1_000_000 });
      b.flat(900);
    };
    const { w, r } = one(layout(pole), X0 + 100);
    const events = run(w, 90, [IN_RIGHT]);
    expect(ofKind(events, EV_KNOCK)).toHaveLength(0);
    expect(r.mode).toBe(UP);
    expect(r.x).toBeLessThan(X0 + 300);
  });

  test("a spinning sweeper knocks a runner standing in its way", () => {
    const sweeper = (b: Builder) => {
      b.bar({ px: b.x + 300, py: -30, from: -118, to: 118, period: 150 });
      b.flat(900);
    };
    const { w } = one(layout(sweeper), X0 + 300 + 90);
    expect(ofKind(run(w, 150), EV_KNOCK).length).toBeGreaterThan(0);
  });

  test("a belt carries whoever stands on it, and slows whoever runs against it", () => {
    const belt = layout((b) => {
      b.flat(1200, 0, "belt").belt = -150;
    });
    const still = one(belt, X0 + 600);
    run(still.w, 30);
    expect(still.r.vx).toBeCloseTo(-150, 0);
    expect(still.r.x).toBeLessThan(X0 + 600 - 60);
    const against = one(belt, X0 + 600);
    run(against.w, 40, [IN_RIGHT]);
    expect(against.r.vx).toBeCloseTo(TUNE.run - 150, 0);
  });

  test("a pad throws up whatever lands on it", () => {
    const pad = layout((b) => {
      b.flat(200, 0, "pad").bounce = 900;
      b.flat(600);
    });
    const { w, r } = one(pad, X0 + 100);
    r.y = -R - 30;
    r.coy = 0;
    let top = 0;
    const events: number[][] = [];
    for (let i = 0; i < 70; i++) {
      events.push(...run(w, 1));
      top = Math.max(top, -r.y - R);
    }
    expect(ofKind(events, EV_BOUNCE)).toHaveLength(1);
    expect(top).toBeGreaterThan(215);
    expect(top).toBeLessThan(250);
  });

  test("a lift carries its rider across, and up", () => {
    const across = layout((b) => {
      // At rest when the world's clock starts (tick 180).
      b.box({ x: b.x + 20, y: 0, w: 130, h: 26, mx: 300, period: 240, phase: 60, look: "lift" });
      b.pit(470);
      b.flat(300);
    });
    const a = one(across, X0 + 85);
    run(a.w, 120);
    // Half a loop on: the lift is at its far end, and so is the rider.
    expect(a.r.mode).toBe(UP);
    expect(a.r.x).toBeGreaterThan(X0 + 85 + 280);
    expect(a.r.y).toBeCloseTo(-R, 0);

    const up = layout((b) => {
      b.box({ x: b.x + 20, y: 0, w: 130, h: 26, my: -140, period: 240, phase: 60, look: "lift" });
      b.pit(170);
      b.flat(300, -140);
    });
    const u = one(up, X0 + 85);
    run(u.w, 120);
    expect(u.r.y).toBeCloseTo(-140 - R, 0);
    expect(u.r.mode).toBe(UP);
  });

  test("a plank tips under a runner's weight, towards their side, and levels again", () => {
    const plank = layout((b) => {
      b.pit(40);
      b.saw({ px: b.x + 118, py: 0, half: 118 });
      b.pit(276);
      b.flat(400);
    });
    const { w, r } = one(plank, X0 + 40 + 118 + 80);
    run(w, 50);
    expect(w.saws[0]).toBeGreaterThan(0.15);
    // Still on it, lower than the pivot.
    expect(r.saw).toBe(0);
    expect(r.y).toBeGreaterThan(-R + 5);
    put(w, 0, X0 + 40 + 118 - 80, -R - 45);
    run(w, 100);
    expect(w.saws[0]).toBeLessThan(-0.15);
    // Nobody on it: back to level.
    put(w, 0, X0 - 100);
    run(w, 300);
    expect(Math.abs(w.saws[0])).toBeLessThan(0.02);
  });

  test("a ball bowled along the deck knocks a runner over; a jump clears it", () => {
    const bowl = (b: Builder) => {
      b.cannon({ x: b.x + 700, y: -17, vx: -300, period: 1000, phase: 0, life: 150 });
      b.flat(900);
    };
    const hit = started(layout(bowl));
    hit.tick = 1000;
    put(hit, 0, X0 + 350);
    expect(ofKind(run(hit, 100), EV_KNOCK)).toHaveLength(1);
    expect(hit.runners[0]!.mode).toBe(DOWN);

    const clear = started(layout(bowl));
    clear.tick = 1000;
    put(clear, 0, X0 + 350);
    // The ball is there in about 1.1 s: jump just before.
    const events = run(clear, 52);
    events.push(...run(clear, 40, [IN_JUMP]));
    expect(ofKind(events, EV_KNOCK)).toHaveLength(0);
  });
});

describe("runners against each other", () => {
  test("a pack runs together: nobody is pushed apart, held up or jolted", () => {
    const w = started(FLAT, [0, 1, 2]);
    put(w, 0, 1000);
    put(w, 1, 1008);
    put(w, 2, 1016);
    // Standing on top of each other, nothing moves them.
    run(w, 30);
    expect(w.runners.slice(0, 3).map((r) => r!.x)).toEqual([1000, 1008, 1016]);
    const events = run(w, 90, [IN_RIGHT, IN_RIGHT, IN_RIGHT]);
    expect(ofKind(events, EV_BUMP)).toHaveLength(0);
    expect(w.runners[1]!.x - w.runners[0]!.x).toBeCloseTo(8, 3);
    expect(w.runners[2]!.x - w.runners[0]!.x).toBeCloseTo(16, 3);
    expect(w.runners[0]!.vx).toBeCloseTo(TUNE.run, 3);
  });

  test("a runner on their feet runs straight through another", () => {
    const w = started(FLAT, [0, 1]);
    const a = put(w, 0, 1000);
    const b = put(w, 1, 1150);
    const free = started(FLAT, [0]);
    const alone = put(free, 0, 1000);
    const events = run(w, 90, [IN_RIGHT, 0]);
    run(free, 90, [IN_RIGHT]);
    expect(ofKind(events, EV_BUMP)).toHaveLength(0);
    expect(a.x).toBe(alone.x);
    expect(a.x).toBeGreaterThan(b.x);
    expect(b.x).toBe(1150);
  });

  test("a tumbling runner jolts whoever it flies into", () => {
    const w = started(FLAT, [0, 1]);
    const a = put(w, 0, 1000);
    const b = put(w, 1, 1060);
    a.mode = DOWN;
    a.vx = 500;
    const events = run(w, 30);
    const bump = ofKind(events, EV_BUMP);
    expect(bump).toHaveLength(1);
    expect(bump[0].slice(1, 3)).toEqual([0, 1]);
    // Pushed along, not knocked over; and the tumbler lost some of its speed to them.
    expect(b.x).toBeGreaterThan(1065);
    expect(b.mode).toBe(UP);
    const free = started(FLAT, [0]);
    const alone = put(free, 0, 1000);
    alone.mode = DOWN;
    alone.vx = 500;
    run(free, 30);
    expect(a.x).toBeLessThan(alone.x - 5);
  });

  test("a dive knocks an upright runner over", () => {
    const d = started(FLAT, [0, 1]);
    put(d, 0, 1000);
    const hit = put(d, 1, 1150);
    run(d, 20, [IN_RIGHT, 0]);
    const events = run(d, 1, [IN_RIGHT | IN_DIVE, 0]);
    events.push(...run(d, 40, [IN_RIGHT, 0]));
    expect(ofKind(events, EV_SHOVE)[0].slice(0, 3)).toEqual([EV_SHOVE, 0, 1]);
    expect(hit.mode === DOWN || hit.mode === RISE).toBe(true);
    expect(hit.x).toBeGreaterThan(1160);
  });

  test("a runner just put back touches nobody", () => {
    const w = started(FLAT, [0, 1]);
    const a = put(w, 0, 1000);
    const b = put(w, 1, 1100);
    b.safe = 600;
    const events = run(w, 60, [IN_RIGHT, 0]);
    expect(ofKind(events, EV_BUMP)).toHaveLength(0);
    expect(b.x).toBe(1100);
    expect(a.vx).toBeCloseTo(TUNE.run, 3);
    expect(a.x).toBeGreaterThan(b.x);
  });
});

describe("a round", () => {
  test("nobody moves before go, and a button held through the countdown isn't a press", () => {
    const w = newWorld(FLAT, [0], 1);
    const x0 = w.runners[0]!.x;
    const before = run(w, COUNTDOWN_TICKS, [IN_RIGHT | IN_JUMP]);
    expect(w.runners[0]!.x).toBe(x0);
    expect(ofKind(before, EV_GO)).toHaveLength(1);
    expect(w.tick).toBe(w.go);
    const after = run(w, 10, [IN_RIGHT | IN_JUMP]);
    expect(ofKind(after, EV_JUMP)).toHaveLength(0);
    expect(w.runners[0]!.x).toBeGreaterThan(x0);
  });

  test("the grid lines runners up front first, and the first across starts the countdown", () => {
    const w = newWorld(FLAT, [2, 0, 1], 2);
    expect(w.runners[2]!.x).toBeGreaterThan(w.runners[0]!.x);
    expect(w.runners[0]!.x).toBeGreaterThan(w.runners[1]!.x);
    expect(w.deadline).toBe(COUNTDOWN_TICKS + ROUND_CAP_TICKS);
    w.tick = w.go;
    put(w, 2, FLAT.finishX - 20);
    const events = run(w, 10, [0, 0, IN_RIGHT]);
    const fin = ofKind(events, EV_FINISH);
    expect(fin).toHaveLength(1);
    expect(fin[0].slice(0, 3)).toEqual([EV_FINISH, 2, 1]);
    expect(w.runners[2]!.mode).toBe(DONE);
    expect(w.deadline).toBe(fin[0][3] + FINISH_COUNTDOWN_TICKS);
    expect(isOver(w)).toBe(false);

    // The second across fills the places: the round is decided, and plays on for a moment.
    put(w, 1, FLAT.finishX - 20);
    const more = run(w, 10, [0, IN_RIGHT, 0]);
    expect(ofKind(more, EV_OVER)).toHaveLength(1);
    expect(isOver(w)).toBe(true);
    expect(isDone(w)).toBe(false);
    const order = standings(w);
    expect(order.map((s) => s.slot)).toEqual([2, 1, 0]);
    expect(order.map((s) => s.through)).toEqual([true, true, false]);
    run(w, LINGER_TICKS + 5);
    expect(isDone(w)).toBe(true);
    const tick = w.tick;
    run(w, 5);
    expect(w.tick).toBe(tick);
  });

  test("runners who cross on the same tick place by how far past the line they are", () => {
    const w = started(FLAT, [0, 1, 2], 1);
    // Apart on the deck, each a step short of the line: their first step takes both across.
    put(w, 0, FLAT.finishX - 0.5).safe = 600;
    put(w, 1, FLAT.finishX - 0.2).safe = 600;
    const fin = ofKind(run(w, 1, [IN_RIGHT, IN_RIGHT, 0]), EV_FINISH);
    expect(fin.map((e) => [e[1], e[2]])).toEqual([
      [1, 1],
      [0, 2],
    ]);
    // One place: only the first of them goes through.
    const order = standings(w);
    expect(order.map((s) => s.slot)).toEqual([1, 0, 2]);
    expect(order.map((s) => s.through)).toEqual([true, false, false]);
  });

  test("crossing once the round is decided earns no place", () => {
    const w = started(FLAT, [0, 1, 2], 1);
    put(w, 1, FLAT.finishX - 0.2);
    put(w, 0, FLAT.finishX - 30);
    const events = run(w, 30, [IN_RIGHT, IN_RIGHT, 0]);
    expect(ofKind(events, EV_FINISH).map((e) => e[1])).toEqual([1]);
    expect(w.runners[0]!.x).toBeGreaterThan(FLAT.finishX);
    expect(w.runners[0]!.place).toBe(0);
    expect(standings(w).map((s) => s.through)).toEqual([true, false, false]);
  });

  test("when the time runs out, the places left go to whoever got furthest", () => {
    const w = started(FLAT, [0, 1, 2, 3], 2);
    put(w, 3, FLAT.finishX - 10);
    run(w, 5, [0, 0, 0, IN_RIGHT]);
    put(w, 0, 1500);
    put(w, 1, 1900);
    put(w, 2, 1200);
    expect(isOver(w)).toBe(false);
    w.tick = w.deadline - 2;
    const events = run(w, 4);
    expect(ofKind(events, EV_OVER)).toHaveLength(1);
    const order = standings(w);
    expect(order.map((s) => s.slot)).toEqual([3, 1, 0, 2]);
    expect(order.map((s) => s.through)).toEqual([true, true, false, false]);

    const rows = roundRows(
      w,
      [0, 1, 2, 3].map((i) => ({ id: `p${i}`, name: `P${i}`, color: "#fff", cpu: null, filler: false })),
    );
    expect(rows.map((r) => r.id)).toEqual(["p3", "p1", "p0", "p2"]);
    expect(rows[0].time).toBeGreaterThan(0);
    expect(rows[1].time).toBe(-1);
    expect(rows[1].far).toBeGreaterThan(rows[2].far);
  });

  test("with nobody across, the cap ends the round", () => {
    const w = started(FLAT, [0, 1], 1);
    w.tick = w.deadline - 1;
    put(w, 1, 1400);
    expect(ofKind(run(w, 2), EV_OVER)).toHaveLength(1);
    expect(standings(w)[0].slot).toBe(1);
  });

  test("the same inputs give the same round", () => {
    const play = () => {
      const w = newWorld(FLAT, [0, 1, 2], 3);
      for (let i = 0; i < 600; i++) {
        const a = IN_RIGHT | (i % 50 < 12 ? IN_JUMP : 0);
        const b = i % 90 < 45 ? IN_RIGHT : IN_LEFT | (i % 30 === 0 ? IN_DIVE : 0);
        stepWorld(w, [a, b, i % 7 ? IN_RIGHT : 0]);
      }
      return JSON.stringify(w.runners);
    };
    expect(play()).toBe(play());
  });
});

describe("frames", () => {
  test("a frame carries the round, and a world read from one steps on alike", () => {
    const plank = layout((b) => {
      b.pit(40);
      b.saw({ px: b.x + 118, py: 0, half: 118 });
      b.pit(276);
      b.flat(900);
    });
    const w = newWorld(plank, [0, 1, 2], 2);
    const inputs = [IN_RIGHT, IN_RIGHT | IN_JUMP, IN_RIGHT];
    run(w, COUNTDOWN_TICKS + 170, inputs);
    w.events.push([EV_GO]);
    const f = frameOf(w, 7);
    expect(f.run).toBe(7);
    expect(f.e).toEqual([[EV_GO]]);
    expect(JSON.parse(JSON.stringify(f))).toEqual(f);

    const copy = readFrame(f, newWorld(plank, [], 0));
    expect(copy.tick).toBe(w.tick);
    expect(copy.quota).toBe(2);
    expect(copy.deadline).toBe(w.deadline);
    expect(copy.saws).toHaveLength(2);
    for (let s = 0; s < 3; s++) expect(runnerToNumbers(copy.runners[s]!)).toEqual(runnerToNumbers(w.runners[s]!));
    expect(copy.runners[3]).toBeNull();

    w.events = [];
    for (let i = 0; i < 12; i++) {
      stepWorld(w, inputs);
      stepWorld(copy, inputs);
    }
    for (let s = 0; s < 3; s++) {
      expect(Math.abs(copy.runners[s]!.x - w.runners[s]!.x)).toBeLessThan(2);
      expect(Math.abs(copy.runners[s]!.y - w.runners[s]!.y)).toBeLessThan(2);
      expect(copy.runners[s]!.mode).toBe(w.runners[s]!.mode);
    }
  });
});
