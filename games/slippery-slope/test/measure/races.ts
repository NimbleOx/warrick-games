import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { drive, newPilot, type Skill } from "../../src/shared/ai";
import type { Course } from "../../src/shared/courses";
import { inPowder } from "../../src/shared/courses";
import {
  EV_BANK,
  EV_GATE,
  EV_LAND,
  EV_TAKEOFF,
  EV_WIPEOUT,
  LAND_SIDEWAYS,
  LAND_STRAIGHT,
  TAKEOFF_HOP,
  TAKEOFF_KICKER,
  newWorld,
  speedOf,
  standings,
  stepWorld,
} from "../../src/shared/sim";

/** A sled this slow (units a second) is nearly still. */
export const STILL_SPEED = 30;

/** What one CPU-only race did. */
export interface RaceStats {
  levels: CpuLevel[];
  /** Slots best placed first. */
  order: number[];
  /** By slot: the grid place it started from (0–7: 0–3 the front row). */
  grid: number[];
  /** By slot: race time finished (ticks, 0: didn't), the fastest it went, its wipeouts. */
  fin: number[];
  top: number[];
  falls: number[];
  /** By slot: wipeouts by cause (`CAUSE_*` index). */
  causesBy: number[][];
  /** By slot: kickers taken, straight landings off them, gates taken, hops, ticks in a tow (over a half). */
  kicks: number[];
  straights: number[];
  gates: number[];
  hops: number[];
  towed: number[];
  /** By slot: ticks racing, in the powder, nearly still. */
  liveBy: number[];
  powderBy: number[];
  stillBy: number[];
  /** Race time when it ended (ticks). */
  ended: number;
  /** Wipeouts by cause (`CAUSE_*` index), straight landings, sideways landings, bank knocks. */
  causes: number[];
  straight: number;
  sideways: number;
  banks: number;
  /** Ticks racing, in the powder, and nearly still (all sleds). */
  live: number;
  powder: number;
  still: number;
  /** How often the leader changed (looked at every half second from 10 s in until the first finish). */
  leadChanges: number;
  /** Places gained, summed over the sleds (looked at as `leadChanges`). */
  passes: number;
  /** Wall time to simulate it, and the part of it in the pilots. */
  ms: number;
  pilotMs: number;
}

/** A seed for a pilot, from the race's seed and its slot. */
export const pilotSeed = (seed: number, slot: number): number => (Math.imul(seed, 7919) + slot * 104729 + 17) >>> 0;

/** Options for a measurement: skills to ride with instead of the levels' (at their best form). */
export interface RaceOpts {
  skills?: Skill[];
}

/** One CPU-only race on a pinned seed, slot i at `levels[i]`, run to its end. */
export function cpuRace(levels: CpuLevel[], seed: number, course: Course, opts: RaceOpts = {}): RaceStats {
  const slots = levels.map((_, i) => i);
  const w = newWorld(course, slots, seed);
  const pilots = levels.map((lv, i) => {
    const p = newPilot(lv, pilotSeed(seed, i));
    if (opts.skills) {
      p.skill = { ...opts.skills[i] };
      p.form = 1;
    }
    return p;
  });
  const grid = slots.map((s) =>
    course.grid.findIndex((g) => Math.abs(g.x - w.sleds[s]!.x) < 1e-6 && Math.abs(g.y - w.sleds[s]!.y) < 1e-6),
  );
  const zero = (): number[] => slots.map(() => 0);
  const st: RaceStats = {
    levels,
    order: [],
    grid,
    fin: [],
    top: [],
    falls: [],
    causesBy: slots.map(() => [0, 0, 0, 0, 0]),
    kicks: zero(),
    straights: zero(),
    gates: zero(),
    hops: zero(),
    towed: zero(),
    liveBy: zero(),
    powderBy: zero(),
    stillBy: zero(),
    ended: 0,
    causes: [0, 0, 0, 0, 0],
    straight: 0,
    sideways: 0,
    banks: 0,
    live: 0,
    powder: 0,
    still: 0,
    leadChanges: 0,
    passes: 0,
    ms: 0,
    pilotMs: 0,
  };
  const inputs = Array<number>(8).fill(0);
  const fromKicker = zero();
  let leader = -1;
  let before: number[] = [];
  const t0 = performance.now();
  while (w.tick < w.end) {
    const p0 = performance.now();
    for (const s of slots) inputs[s] = drive(pilots[s], w, s);
    st.pilotMs += performance.now() - p0;
    stepWorld(w, inputs);
    if (w.tick > w.go)
      for (const s of slots) {
        const k = w.sleds[s]!;
        if (k.fin > 0) continue;
        st.liveBy[s]++;
        if (inPowder(course, k.d)) st.powderBy[s]++;
        if (speedOf(k) < STILL_SPEED) st.stillBy[s]++;
        if (k.tow > 0.5) st.towed[s]++;
      }
    for (const e of w.events) {
      if (e[0] === EV_WIPEOUT) {
        st.causes[e[2]]++;
        st.causesBy[e[1]][e[2]]++;
      } else if (e[0] === EV_TAKEOFF) {
        if (e[2] === TAKEOFF_KICKER) st.kicks[e[1]]++;
        else if (e[2] === TAKEOFF_HOP) st.hops[e[1]]++;
        fromKicker[e[1]] = e[2] === TAKEOFF_KICKER ? 1 : 0;
      } else if (e[0] === EV_LAND) {
        if (e[3] === LAND_STRAIGHT) {
          st.straight++;
          if (fromKicker[e[1]]) st.straights[e[1]]++;
        } else if (e[3] === LAND_SIDEWAYS) st.sideways++;
      } else if (e[0] === EV_GATE) st.gates[e[1]]++;
      else if (e[0] === EV_BANK) st.banks++;
    }
    w.events = [];
    const t = w.tick - w.go;
    if (t >= 600 && t % 30 === 0 && w.finished === 0) {
      const order = standings(w);
      if (leader >= 0 && order[0] !== leader) st.leadChanges++;
      leader = order[0];
      if (before.length) order.forEach((s, i) => (st.passes += Math.max(0, before.indexOf(s) - i)));
      before = order;
    }
  }
  st.ms = performance.now() - t0;
  st.ended = w.tick - w.go;
  st.order = standings(w);
  for (const s of slots) {
    const k = w.sleds[s]!;
    st.fin.push(k.fin);
    st.top.push(k.top);
    st.falls.push(k.falls);
  }
  st.live = st.liveBy.reduce((a, b) => a + b, 0);
  st.powder = st.powderBy.reduce((a, b) => a + b, 0);
  st.still = st.stillBy.reduce((a, b) => a + b, 0);
  return st;
}
