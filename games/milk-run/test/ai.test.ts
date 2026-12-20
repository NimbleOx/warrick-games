import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { describe, expect, it } from "vitest";
import { drive, newPilot, SKILLS, type Pilot } from "../src/shared/ai";
import { RACE_CAP_TICKS } from "../src/shared/constants";
import {
  EV_HIT,
  EV_USE,
  ITEM_BOOST,
  ITEM_CHURN,
  ITEM_NONE,
  ITEM_SHIELD,
  ITEM_SPILL,
  SPILL,
  TUNE,
  facingTrack,
  newWorld,
  progress,
  stepWorld,
  type Kart,
  type World,
} from "../src/shared/sim";
import { pointAt, TRACKS } from "../src/shared/tracks";
import { OVAL, ofKind, place, started } from "./helpers";
import { cpuRace } from "./measure/races";

const LEVELS: CpuLevel[] = ["easy", "normal", "hard"];

/** Step the world with pilots in some slots (the rest sit still), collecting the events. */
function fly(w: World, pilots: (Pilot | null)[], ticks: number, each?: (w: World) => void): number[][] {
  const out: number[][] = [];
  for (let t = 0; t < ticks; t++) {
    each?.(w);
    const inputs = pilots.map((p, i) => (p && w.karts[i] ? drive(p, w, i) : 0));
    stepWorld(w, inputs);
    out.push(...w.events);
    w.events = [];
  }
  return out;
}

const median = (xs: number[]): number => xs.slice().sort((a, b) => a - b)[xs.length >> 1];

describe("the CPU drivers", () => {
  it("have the three levels, and a pilot is plain data", () => {
    expect(Object.keys(SKILLS)).toEqual(LEVELS);
    const p = newPilot("hard", 5);
    expect(JSON.parse(JSON.stringify(p))).toEqual(p);
  });

  it.each(TRACKS.map((t) => [t.name, t] as const))("every level finishes on %s without sticking", (_, track) => {
    for (const level of LEVELS) {
      for (const seed of [11, 12, 13]) {
        const st = cpuRace(Array<CpuLevel>(5).fill(level), seed, track, 2);
        expect(st.fin.every((f) => f > 0)).toBe(true);
        expect(st.ended).toBeLessThan(RACE_CAP_TICKS / 3);
        expect(st.still / st.live).toBeLessThan(0.02);
      }
    }
  });

  it.each(TRACKS.map((t) => [t.name, t] as const))("order by lap time on %s: Hard, then Normal, then Easy", (_, track) => {
    const lap = (level: CpuLevel): number => {
      const laps: number[] = [];
      for (const seed of [21, 22, 23]) laps.push(...cpuRace(Array<CpuLevel>(6).fill(level), seed, track, 2).laps.flat());
      return median(laps);
    };
    const hard = lap("hard");
    const normal = lap("normal");
    const easy = lap("easy");
    // Measured: Normal about 7–9% slower than Hard, Easy about 9% slower than Normal.
    expect(normal).toBeGreaterThan(hard * 1.03);
    expect(easy).toBeGreaterThan(normal * 1.04);
    // And Hard near the best a float can do: the track's length at top speed, give or take the line.
    expect(hard / 60).toBeLessThan((track.total / TUNE.topSpeed) * 1.15);
  });

  it("in mixed races, Hard finishes ahead of Easy (whoever wins)", () => {
    let hardAhead = 0;
    let pairs = 0;
    for (const seed of [31, 32, 33, 34]) {
      const st = cpuRace(["easy", "normal", "hard", "easy", "normal", "hard"], seed, TRACKS[seed % 3], 2);
      for (const h of [2, 5])
        for (const e of [0, 3]) {
          pairs++;
          if (st.order.indexOf(h) < st.order.indexOf(e)) hardAhead++;
        }
    }
    expect(hardAhead / pairs).toBeGreaterThan(0.8);
  });

  it.each(LEVELS)("on %s, turns round when facing the wrong way, and gets going", (level) => {
    const w = started([0]);
    const k = place(w, 0, 5000, 0, 0, Math.PI);
    expect(facingTrack(k, OVAL)).toBeLessThan(-0.9);
    const from = progress(k, OVAL);
    fly(w, [newPilot(level, 3)], 60 * 6);
    expect(facingTrack(k, OVAL)).toBeGreaterThan(0.9);
    expect(progress(k, OVAL) - from).toBeGreaterThan(800);
  });

  it.each(LEVELS)("on %s, backs off a wall it's parked nose against, and gets going", (level) => {
    for (const side of [-1, 1]) {
      const w = started([0]);
      // Against the wall, pointing straight at it.
      const k = place(w, 0, 5000, side * (OVAL.wall - TUNE.radius - 1), 0, side * (Math.PI / 2));
      const from = progress(k, OVAL);
      fly(w, [newPilot(level, 4)], 60 * 6);
      expect(facingTrack(k, OVAL)).toBeGreaterThan(0.9);
      expect(progress(k, OVAL) - from).toBeGreaterThan(800);
    }
  });

  it("recovers from being turned round in Harbour Road's hairpin", () => {
    const t = TRACKS[2];
    // The tightest sample: the hairpin.
    let at = 0;
    for (let i = 0; i < t.n; i++) if (Math.abs(t.curv[i]) > Math.abs(t.curv[at])) at = i;
    for (const level of LEVELS) {
      const w = newWorld(t, [0], 1, 3);
      w.tick = w.go;
      const k = w.karts[0]!;
      const p = pointAt(t, t.cum[at], 40);
      Object.assign(k, { x: p.x, y: p.y, a: p.a + Math.PI, vx: 0, vy: 0, seg: at, along: t.cum[at], lap: 1, top: 1 });
      const from = progress(k, t);
      fly(w, [newPilot(level, 8)], 60 * 8);
      expect(progress(k, t) - from).toBeGreaterThan(1000);
    }
  });

  it.each(["normal", "hard"] as CpuLevel[])("on %s, goes round a puddle on its line", (level) => {
    // Normal notices most puddles, not all: count over several, each a fresh pilot and puddle.
    let hit = 0;
    for (let id = 1; id <= 8; id++) {
      const w = started([0, 1]);
      place(w, 1, 15000, 0, 0); // Out of the way, far ahead.
      place(w, 0, 3000, 0, 560);
      const s = pointAt(OVAL, 3900, 0);
      w.spills.push({ id: 100 + id, owner: 1, x: s.x, y: s.y, life: SPILL.life });
      w.nextId = 200;
      const pilot = newPilot(level, id);
      pilot.lane = pilot.laneTo = 0;
      pilot.laneFor = 600;
      const events = fly(w, [pilot, null], 120);
      hit += ofKind(events, EV_HIT).length;
    }
    if (level === "hard") expect(hit).toBe(0);
    else expect(hit).toBeLessThanOrEqual(4);
  });

  describe("use their pickups", () => {
    /** A pilot with an item, on the oval's long straight, alone or with company. */
    function holding(
      item: number,
      level: CpuLevel = "normal",
      setup?: (w: World, k: Kart) => void,
    ): { w: World; k: Kart; p: Pilot } {
      const w = started([0, 1]);
      place(w, 1, 15000, 0, 0);
      const k = place(w, 0, 2000, 0, 560);
      k.item = item;
      setup?.(w, k);
      return { w, k, p: newPilot(level, 9) };
    }
    const usedWithin = (w: World, p: Pilot, ticks: number, item: number, each?: (w: World) => void): number => {
      const events = fly(w, [p, null], ticks, each);
      const use = ofKind(events, EV_USE).find((e) => e[1] === 0 && e[2] === item);
      return use ? 1 : 0;
    };
    // Keep the other float parked where the setup put it.
    const park =
      (along: number, d = 0) =>
      (w: World) => {
        const o = w.karts[1]!;
        const pt = pointAt(w.track, along, d);
        Object.assign(o, { x: pt.x, y: pt.y, vx: 0, vy: 0, along, d, seg: pt.seg });
      };

    it.each(LEVELS)("on %s: a Gold Top on a straight at once", (level) => {
      const { w, p } = holding(ITEM_BOOST, level);
      expect(usedWithin(w, p, 20, ITEM_BOOST)).toBe(1);
    });

    it.each(LEVELS)("on %s: a Runaway Churn with a float ahead within reach", (level) => {
      const { w, p } = holding(ITEM_CHURN, level, (w) => place(w, 1, 2700, 0, 0));
      expect(usedWithin(w, p, 20, ITEM_CHURN, park(2700))).toBe(1);
    });

    it("a careful level holds its Churn while the float ahead is wrapped in Bubble Wrap", () => {
      const { w, p } = holding(ITEM_CHURN, "hard", (w) => {
        place(w, 1, 2700, 0, 0);
        w.karts[1]!.shield = 600;
      });
      expect(usedWithin(w, p, 30, ITEM_CHURN, park(2700))).toBe(0);
    });

    it.each(LEVELS)("on %s: Spilt Milk with a float close behind", (level) => {
      const { w, p } = holding(ITEM_SPILL, level, (w) => place(w, 1, 1800, 0, 560));
      expect(usedWithin(w, p, 20, ITEM_SPILL)).toBe(1);
    });

    it.each(LEVELS)("on %s: Bubble Wrap with a Churn coming up behind", (level) => {
      const { w, p } = holding(ITEM_SHIELD, level, (w, k) => {
        w.churns.push({ id: 50, owner: 1, along: k.along - 500, d: 0, life: 200 });
      });
      expect(usedWithin(w, p, 20, ITEM_SHIELD)).toBe(1);
    });

    it.each(LEVELS)("on %s: each of them in the end, with no reason to", (level) => {
      for (const item of [ITEM_CHURN, ITEM_SPILL, ITEM_SHIELD]) {
        const { w, p } = holding(item, level);
        expect(usedWithin(w, p, 60 * (SKILLS[level].patience + 2), item, park(15000))).toBe(1);
      }
    });

    it("and in races, use most of what they take", () => {
      const st = cpuRace(["easy", "normal", "hard", "easy", "normal", "hard"], 41, TRACKS[1], 3);
      expect(st.pickups).toBeGreaterThan(10);
      expect(st.uses).toBeGreaterThanOrEqual(st.pickups - 6);
    });
  });

  it("drive the same from the same seed and world", () => {
    const run = (): number[] => {
      const w = newWorld(TRACKS[1], [0, 1, 2], 77, 2);
      const pilots = [newPilot("easy", 5), newPilot("normal", 6), newPilot("hard", 7)];
      const bits: number[] = [];
      for (let t = 0; t < 60 * 30; t++) {
        const inputs = pilots.map((p, i) => drive(p, w, i));
        bits.push(...inputs);
        stepWorld(w, inputs);
        w.events = [];
      }
      return bits;
    };
    expect(run()).toEqual(run());
    const a = cpuRace(["normal", "hard", "easy", "hard"], 5, TRACKS[0], 2);
    const b = cpuRace(["normal", "hard", "easy", "hard"], 5, TRACKS[0], 2);
    expect(a.fin).toEqual(b.fin);
    expect(a.laps).toEqual(b.laps);
  });

  it("never look at another float's hand", () => {
    const w = newWorld(TRACKS[2], [0, 1, 2, 3], 5, 2);
    const pilots = LEVELS.map((l, i) => newPilot(l, i + 1)).concat([newPilot("hard", 9)]);
    const real = w.karts.slice();
    const inputs: number[] = [];
    for (let t = 0; t < 60 * 40; t++) {
      for (let me = 0; me < 4; me++) {
        // Every other float, as this pilot sees it: its hand can't be read.
        w.karts = real.map((k, s) =>
          !k || s === me
            ? k
            : new Proxy(k, {
                get(target, prop, recv) {
                  if (prop === "item") throw new Error(`pilot ${me} read float ${s}'s hand`);
                  return Reflect.get(target, prop, recv);
                },
              }),
        );
        inputs[me] = drive(pilots[me], w, me);
        w.karts = real;
      }
      // Give everyone something to hold now and then, so the pilots have pickups to think about.
      if (t % 300 === 0) for (const k of real) if (k && k.item === ITEM_NONE) k.item = 1 + ((t / 300 + k.slot) % 4);
      stepWorld(w, inputs);
      w.events = [];
    }
    expect(real.filter((k) => k).every((k) => k!.lap >= 1)).toBe(true);
  });
});
