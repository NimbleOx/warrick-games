import { mulberry32, randInt } from "@warrick/kit/shared/rng";
import { describe, expect, test } from "vitest";
import { TICK_HZ } from "../src/shared/constants";
import {
  Car,
  EV_FLIP,
  EV_RESPAWN,
  EV_WRECK,
  IN_BRAKE,
  IN_GAS,
  TUNE,
  WRECK_FELL,
  WRECK_ROOF,
  WRECK_STUCK,
  carFromNumbers,
  carHash,
  carNumbers,
  moverPose,
  startCar,
  stepCar,
} from "../src/shared/sim";
import { buildStage, stageById, type Stage } from "../src/shared/stages";
import localSource from "../src/shared/local.ts?raw";
import simSource from "../src/shared/sim.ts?raw";
import stagesSource from "../src/shared/stages.ts?raw";
import constantsSource from "../src/shared/constants.ts?raw";

/** A player mashing the pedals: changes every few ticks, gas more often than not. */
function randomInputs(seed: number, ticks: number): [number, number][] {
  const rng = mulberry32(seed);
  const log: [number, number][] = [];
  for (let tick = 0; tick < ticks; tick += randInt(rng, 4, 50)) {
    const r = rng();
    log.push([tick, r < 0.75 ? IN_GAS : r < 0.88 ? IN_BRAKE : r < 0.96 ? 0 : IN_GAS | IN_BRAKE]);
  }
  return log;
}

function replay(stage: Stage, log: [number, number][], ticks: number, from?: Car): Car {
  const c = from ?? startCar(stage);
  let next = log.findIndex((e) => e[0] > c.tick);
  if (next < 0) next = log.length;
  let bits = 0;
  for (const e of log) if (e[0] <= c.tick) bits = e[1];
  while (c.tick < ticks) {
    while (next < log.length && log[next][0] <= c.tick) bits = log[next++][1];
    stepCar(c, bits, stage);
  }
  return c;
}

/** A flat test stage: `len` of flat ground, then whatever pieces follow. */
const FLAT = buildStage({ id: "test-flat", name: "Flat", difficulty: 1, cap: 60, track: [["flat", 4000], ["finish"]] }, 0);

/** A car at (x, y), at angle a, still. */
function carAt(stage: Stage, x: number, y: number, a: number): Car {
  const c = startCar(stage);
  const dx = x - c.x;
  const dy = y - c.y;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  c.x = x;
  c.y = y;
  c.a = a;
  for (let i = 0; i < 2; i++) {
    // Turn the wheels round the chassis with it.
    const rx = c.wx[i] + dx - x;
    const ry = c.wy[i] + dy - y;
    c.wx[i] = x + rx * cos - ry * sin;
    c.wy[i] = y + rx * sin + ry * cos;
  }
  return c;
}

function run(c: Car, stage: Stage, ticks: number, bits = 0): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < ticks; i++) {
    stepCar(c, bits, stage);
    for (const e of c.events) out.push([e.k, e.i, c.tick]);
  }
  return out;
}

describe("determinism", () => {
  // Thirty seconds of a random driver on Lift Off (movers, wrecks, respawns). If the physics or
  // the stages change on purpose, put the new hash here; otherwise this failing means the sim
  // stopped being deterministic.
  test("a recorded drive hashes the same", () => {
    const ticks = 30 * TICK_HZ;
    const c = replay(stageById("lift-off")!, randomInputs(99, ticks), ticks);
    // It gets past the lift, and wrecks and flips on the way: the whole sim is in the hash.
    expect(c.cp).toBeGreaterThanOrEqual(1);
    expect(c.wrecks).toBeGreaterThan(0);
    expect(c.flips).toBeGreaterThan(0);
    expect(carHash(c)).toBe(GOLDEN);
  });

  test("a car restored from a snapshot carries on exactly the same", () => {
    const log = randomInputs(7, 2400);
    const half = replay(stageById("gap-year")!, log, 1200);
    const copy = carFromNumbers(carNumbers(half));
    replay(stageById("gap-year")!, log, 2400, half);
    replay(stageById("gap-year")!, log, 2400, copy);
    expect(carHash(copy)).toBe(carHash(half));
    expect(carHash(half)).toBe(carHash(replay(stageById("gap-year")!, log, 2400)));
  });

  test("the sim uses only arithmetic that every engine rounds the same", () => {
    for (const src of [simSource, stagesSource, localSource, constantsSource]) {
      const code = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      expect(code).not.toMatch(/Math\.(?!sqrt|abs|min|max|floor|round|imul)\w+/);
      expect(code).not.toMatch(/\*\*/);
    }
  });
});

describe("the car", () => {
  test("settles on flat ground on its wheels, and stays put", () => {
    const c = startCar(FLAT);
    run(c, FLAT, 120);
    expect(c.touch & 3).toBe(3);
    expect(Math.abs(c.a)).toBeLessThan(0.01);
    expect(Math.abs(c.vx) + Math.abs(c.vy)).toBeLessThan(1);
    const x = c.x;
    run(c, FLAT, 120);
    expect(Math.abs(c.x - x)).toBeLessThan(0.5);
    expect(c.wrecks).toBe(0);
  });

  test("gas takes it towards top speed; brake stops it, then reverses", () => {
    const c = startCar(FLAT);
    run(c, FLAT, 60, IN_GAS);
    expect(c.vx).toBeGreaterThan(400);
    run(c, FLAT, 120, IN_GAS);
    expect(c.vx).toBeGreaterThan(900);
    expect(c.vx).toBeLessThan(TUNE.topSpeed + 50);
    run(c, FLAT, 120, IN_BRAKE);
    expect(c.vx).toBeLessThan(0);
    run(c, FLAT, 180, IN_BRAKE);
    expect(c.vx).toBeLessThan(-200);
    expect(c.vx).toBeGreaterThan(-TUNE.reverseSpeed - 30);
  });

  test("in the air, gas tips the nose up and brake tips it down", () => {
    const up = carAt(FLAT, 800, 900, 0);
    run(up, FLAT, 30, IN_GAS);
    expect(up.a).toBeGreaterThan(0.6);
    const down = carAt(FLAT, 800, 900, 0);
    run(down, FLAT, 30, IN_BRAKE);
    expect(down.a).toBeLessThan(-0.6);
  });

  test("holding gas through a long fall turns a backflip", () => {
    const c = carAt(FLAT, 800, 2500, 0);
    const events = run(c, FLAT, 90, IN_GAS);
    expect(events.some(([k, i]) => k === EV_FLIP && i === 1)).toBe(true);
    expect(c.flips).toBeGreaterThan(0);
  });

  test("landing on the roof wrecks it, and it's put back at the start after the wait", () => {
    const c = carAt(FLAT, 1200, 200, Math.PI);
    const events = run(c, FLAT, 60);
    const wreck = events.find(([k]) => k === EV_WRECK);
    expect(wreck?.[1]).toBe(WRECK_ROOF);
    expect(c.wreck).toBeGreaterThan(0);
    // Gas does nothing while it waits; then it's back at the start, still.
    const x = c.x;
    let back: number[][] = [];
    for (let i = 0; i < TUNE.wreckTicks && !back.length; i++) {
      back = run(c, FLAT, 1, IN_GAS).filter(([k]) => k === EV_RESPAWN);
      if (!back.length) expect(Math.abs(c.x - x)).toBeLessThan(40);
    }
    expect(back.length).toBe(1);
    expect(c.x).toBe(FLAT.checkpoints[0].x);
    expect(c.vx).toBe(0);
    expect(c.a).toBe(0);
    expect(c.wrecks).toBe(1);
  });

  test("landing on its wheels from a drop doesn't wreck it", () => {
    const c = carAt(FLAT, 1200, 400, 0);
    run(c, FLAT, 120);
    expect(c.wrecks).toBe(0);
    expect(c.touch & 3).toBe(3);
  });

  test("lying on its side, it's stuck: wrecked and put back", () => {
    const c = carAt(FLAT, 1200, 60, Math.PI / 2);
    const events = run(c, FLAT, TUNE.stuckTicks + 60);
    expect(events.some(([k, i]) => k === EV_WRECK && (i === WRECK_STUCK || i === WRECK_ROOF))).toBe(true);
  });

  test("falling into a pit wrecks it", () => {
    const stage = stageById("gap-year")!;
    const pit = stage.segs.find((s) => s.ay < -2000)!;
    const c = carAt(stage, pit.ax + 100, -1000, 0);
    const events = run(c, stage, 120);
    expect(events.some(([k, i]) => k === EV_WRECK && i === WRECK_FELL)).toBe(true);
  });

  test("a lift carries a car waiting on it up to the far ledge", () => {
    const stage = stageById("lift-off")!;
    const lift = stage.movers.find((m) => m.kind === "lift")!;
    // On the platform at the start of its wait at the bottom, nose to the far ledge.
    const c = carAt(stage, lift.px, lift.py + 50, 0);
    run(c, stage, 30);
    expect(c.touch & 3).toBe(3);
    const top = lift.keys[2][2];
    let t = c.tick;
    while (moverPose(lift, t).dy < top) t++;
    run(c, stage, t - c.tick + 10);
    expect(c.y).toBeGreaterThan(lift.py + top);
    expect(c.wrecks).toBe(0);
  });
});

// Changed on purpose when Lift Off got a checkpoint before its lift (it splits a flat in two), and
// again when its drawbridge was hinged on the far side.
const GOLDEN = "15bf8a09";
