import type { CpuLevel } from "@warrick/kit/shared/protocol";
import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, it } from "vitest";
import { clearLine, drive, newPilot, wayTo, type Pilot } from "../src/shared/ai";
import type { Arena } from "../src/shared/arenas";
import {
  EV_BLAST,
  EV_PICKUP,
  EV_USE,
  ITEM_MINE,
  ITEM_ROCKET,
  ITEM_SHIELD,
  isAlive,
  segmentClear,
  stepWorld,
  type World,
} from "../src/shared/sim";
import { cpuRound } from "./measure/rounds";
import { OPEN, TOP_DECK, place, started } from "./helpers";

/** Top Deck's obstacles with one pad, where a test wants it. */
const withPad = (arena: Arena, x: number, y: number): Arena => ({ ...arena, id: "test", pads: [{ x, y }] });

/**
 * Step the world with pilots in some slots (the rest sit still), calling `each` before every step
 * with the world as the pilots saw it. Returns the events, each with the tick it happened on.
 */
function fly(w: World, pilots: (Pilot | null)[], ticks: number, each?: (w: World) => void): { tick: number; e: number[] }[] {
  const out: { tick: number; e: number[] }[] = [];
  for (let t = 0; t < ticks; t++) {
    each?.(w);
    const inputs = pilots.map((p, i) => (p && w.karts[i] ? drive(p, w, i) : 0));
    stepWorld(w, inputs);
    for (const e of w.events) out.push({ tick: w.tick, e });
    w.events = [];
  }
  return out;
}

const LEVELS: CpuLevel[] = ["easy", "normal", "hard"];

describe("finding the way", () => {
  it("goes round an obstacle in the straight line", () => {
    // The dome stands between (700, 750) and (1700, 750).
    const way = wayTo(TOP_DECK, 700, 750, 1700, 750);
    expect(way.x !== 1700 || way.y !== 750).toBe(true);
    expect(segmentClear(TOP_DECK, 700, 750, way.x, way.y, 20)).toBe(true);
    expect(way.len).toBeGreaterThan(1000);
    // With nothing in the way, it's the target.
    expect(wayTo(OPEN, 700, 750, 1700, 750)).toEqual({ x: 1700, y: 750, len: 1000 });
  });

  it("judges lines the same as the simulation does", () => {
    const rng = mulberry32(7);
    for (let i = 0; i < 4000; i++) {
      const [x1, y1, x2, y2] = [rng() * 2400, rng() * 1500, rng() * 2400, rng() * 1500];
      const pad = Math.floor(rng() * 30);
      expect(clearLine(TOP_DECK, x1, y1, x2, y2, pad)).toBe(segmentClear(TOP_DECK, x1, y1, x2, y2, pad));
    }
  });

  for (const level of LEVELS) {
    it(`reaches a pad across the arena behind the dome (${level})`, () => {
      const w = started([0], withPad(TOP_DECK, 1700, 750), 3);
      place(w, 0, 650, 750, 0);
      const ev = fly(w, [newPilot(level, 5)], 8 * 60);
      expect(ev.some(({ e }) => e[0] === EV_PICKUP && e[1] === 0)).toBe(true);
    });
  }

  it("backs out of a corner it's nosed into, and gets where it's going", () => {
    const w = started([0], withPad(OPEN, 500, 400), 3);
    // Nose into the top-left corner, touching both walls.
    place(w, 0, 21, 21, (-3 * Math.PI) / 4);
    const pilot = newPilot("normal", 9);
    let backed = false;
    const ev = fly(w, [pilot], 6 * 60, () => (backed ||= pilot.back > 0));
    expect(backed).toBe(true);
    expect(ev.some(({ e }) => e[0] === EV_PICKUP)).toBe(true);
  });
});

describe("the pickups", () => {
  for (const level of ["normal", "hard"] as CpuLevel[]) {
    it(`drives round an armed Banger in its way, when there's room (${level})`, () => {
      const w = started([0, 1], withPad(OPEN, 1400, 750), 3);
      place(w, 0, 700, 750, 0);
      place(w, 1, 2300, 100, Math.PI);
      w.mines.push({ id: 99, owner: 1, x: 1050, y: 750, arm: 0, life: 10_000 });
      // Until it takes the pad (after that, what it took is its own business).
      const pilots = [newPilot(level, 11), null];
      const ev: number[][] = [];
      for (let t = 0; t < 6 * 60 && !ev.some((e) => e[0] === EV_PICKUP); t++) ev.push(...fly(w, pilots, 1).map((x) => x.e));
      expect(ev.some((e) => e[0] === EV_PICKUP && e[1] === 0)).toBe(true);
      expect(ev.some((e) => e[0] === EV_BLAST)).toBe(false);
      expect(w.mines.map((m) => m.id)).toEqual([99]);
    });

    it(`uses an Airbag when a Rocket is coming (${level})`, () => {
      const w = started([0, 1], OPEN, 3);
      const me = place(w, 0, 1200, 400, Math.PI / 2);
      me.item = ITEM_SHIELD;
      place(w, 1, 300, 1300, 0);
      w.rockets.push({ id: 50, owner: 1, x: 650, y: 400, a: 0, life: 200 });
      const ev = fly(w, [newPilot(level, 13), null], 90);
      const used = ev.find(({ e }) => e[0] === EV_USE && e[1] === 0);
      const blast = ev.find(({ e }) => e[0] === EV_BLAST);
      expect(used?.e[2]).toBe(ITEM_SHIELD);
      if (blast) expect(used!.tick).toBeLessThan(blast.tick);
      expect(me.hearts).toBe(3);
    });
  }

  for (const level of LEVELS) {
    it(`fires a Rocket only with a line of sight to its target (${level})`, () => {
      // The target sits still behind the dome; the shooter must come round to see it.
      const w = started([0, 1], { ...TOP_DECK, pads: [] }, 3);
      const me = place(w, 0, 650, 750, 0);
      me.item = ITEM_ROCKET;
      const target = place(w, 1, 1500, 750, 0);
      let sawWhenFired: boolean | null = null;
      let seeing = false;
      const ev = fly(w, [newPilot(level, 17), null], 8 * 60, (w) => {
        seeing = isAlive(w.karts[0]) && segmentClear(w.arena, w.karts[0]!.x, w.karts[0]!.y, target.x, target.y, 0);
        if (w.karts[0]!.item === ITEM_ROCKET) sawWhenFired = seeing;
      });
      const fired = ev.find(({ e }) => e[0] === EV_USE && e[1] === 0 && e[2] === ITEM_ROCKET);
      if (level !== "easy") expect(fired).toBeDefined();
      if (fired) expect(sawWhenFired).toBe(true);
    });
  }

  it("drops a Banger when a kart is on its tail", () => {
    const w = started([0, 1], { ...OPEN, pads: [] }, 3);
    const me = place(w, 0, 1000, 750, 0, 400);
    me.item = ITEM_MINE;
    place(w, 1, 850, 750, 0, 500);
    const ev = fly(w, [newPilot("normal", 21), null], 30);
    expect(ev.some(({ e }) => e[0] === EV_USE && e[1] === 0 && e[2] === ITEM_MINE)).toBe(true);
  });
});

describe("whole rounds", () => {
  it("are the same for the same seeds", () => {
    const levels: CpuLevel[] = ["easy", "normal", "hard", "normal", "hard", "easy"];
    const a = cpuRound(levels, 4242, 40);
    const b = cpuRound(levels, 4242, 40);
    expect({ ...b, ms: 0, pilotMs: 0 }).toEqual({ ...a, ms: 0, pilotMs: 0 });
    expect(a.kos).toBeGreaterThan(0);
  });

  it("never leave a kart stuck, at any level", () => {
    for (let r = 0; r < 3; r++) {
      const s = cpuRound(
        Array.from({ length: 8 }, (_, i) => LEVELS[(i + r) % 3]),
        900 + r,
        120,
      );
      // Nearly still for 3 s at a stretch would be stuck: none is.
      expect(s.longestStill).toBeLessThan(3 * 60);
      expect(s.stuckSpells).toBe(0);
    }
  });

  it("Hard outscores Easy over a fixed batch of rounds", () => {
    let hard = 0;
    let easy = 0;
    for (let r = 0; r < 12; r++) {
      const levels = Array.from({ length: 4 }, (_, i): CpuLevel => ((i + r) % 2 ? "hard" : "easy"));
      for (const k of cpuRound(levels, 7000 + r, 60).karts) {
        if (k.level === "hard") hard += k.kos;
        else easy += k.kos;
      }
    }
    expect(hard).toBeGreaterThan(easy * 1.5);
  });
});
