import { it } from "vitest";
import { fixture, ISLAND } from "../fixtures";
import {
  EV_JUMP,
  EV_LAND,
  ST_REST,
  ST_ROLL,
  ST_TEE,
  cloneWorld,
  copyWorld,
  newWorld,
  putt,
  stepWorld,
  anyMoving,
  TUNE,
} from "../../src/shared/sim";
import { place, settle, started, testHole } from "../helpers";

// The numbers a hole designer and the CPU golfers need: how far a putt goes, what a jump does,
// and what stepping costs. `npm run measure -w games/tee-off`.

it("roll distance by power", () => {
  const open = testHole();
  const rows: string[] = [];
  for (const p of [0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]) {
    const w = started(open);
    putt(w, 0, 0, p);
    const { ticks } = settle(w, w.balls[0]!);
    rows.push(`power ${p.toFixed(2)}: ${Math.round(w.balls[0]!.x - 100)} units, ${(ticks / 60).toFixed(2)} s`);
  }
  console.log(rows.join("\n"));
});

it("jumps by speed at the ramp's foot", () => {
  const hole = testHole({ features: [{ kind: "ramp", at: [400, 360], dir: 0, length: 90, width: 70 }] });
  const rows: string[] = [];
  for (let v = 450; v <= 1400; v += 100) {
    const w = started(hole);
    place(w, 0, 340, 360, v);
    const { events } = settle(w, w.balls[0]!);
    const jump = events.find((e) => e[0] === EV_JUMP);
    const land = events.find((e) => e[0] === EV_LAND);
    rows.push(`foot ${v}: ${jump ? `takes off at ${jump[2]}, flies ${land![2] - 445} units` : "no jump"}`);
  }
  console.log(rows.join("\n"));
});

it("timing", () => {
  const hole = fixture(ISLAND);
  const w = newWorld(hole, [0, 1, 2, 3, 4, 5, 6, 7], { record: false });
  w.tick = w.go;
  // Eight balls rolling all over the busiest hole.
  for (let s = 0; s < 8; s++) place(w, s, 150 + s * 50, 200 + s * 40, 900, s * 0.8);
  let steps = 0;
  const t0 = performance.now();
  for (let i = 0; i < 2000; i++) {
    for (let s = 0; s < 8; s++) {
      const b = w.balls[s]!;
      if (b.state === ST_REST || b.state === ST_TEE) {
        b.state = ST_ROLL;
        b.vx = 800 * Math.cos(i + s);
        b.vy = 800 * Math.sin(i + s);
      }
    }
    stepWorld(w);
    steps++;
  }
  const perStep = ((performance.now() - t0) * 1000) / steps;

  // A trial putt: copy the world, putt, step until everything's at rest.
  const base = newWorld(hole, [0, 1, 2, 3], { record: false });
  base.tick = base.go;
  const scratch = cloneWorld(base);
  let trials = 0;
  let ticks = 0;
  const t1 = performance.now();
  for (let i = 0; i < 400; i++) {
    copyWorld(base, scratch);
    putt(scratch, 0, (i * 0.37) % 6.283, 0.2 + ((i * 0.13) % 0.8));
    while (anyMoving(scratch)) {
      stepWorld(scratch);
      ticks++;
    }
    trials++;
  }
  const perTrial = ((performance.now() - t1) * 1000) / trials;
  console.log(
    `stepWorld, 8 balls rolling on ${hole.name}: ${perStep.toFixed(1)} µs\n` +
      `trial putt (copy, putt, step to rest): ${perTrial.toFixed(0)} µs, ${(ticks / trials).toFixed(0)} ticks on average`,
  );
  void TUNE;
});
