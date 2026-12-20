import { describe, expect, it } from "vitest";
import { drive, newPilot, SKILLS } from "../src/shared/ai";
import { LocalRoom } from "../src/client/loopback";
import { RACE_CAP_TICKS } from "../src/shared/constants";
import { frameOf } from "../src/shared/protocol";
import { IN_GAS, IN_USE, ITEM_BOOST, LANE_GAP, newWorld, placeKart, removeKart, standings, stepWorld } from "../src/shared/sim";
import { TRACKS, gridAlong } from "../src/shared/tracks";
import { cpuRace } from "./measure/races";
import { OVAL, run, started } from "./helpers";

describe("a new race", () => {
  it("deals the grid at random by the seed: every float in a grid place", () => {
    const orders = new Set<string>();
    for (let seed = 1; seed <= 20; seed++) {
      const w = newWorld(TRACKS[0], [0, 1, 2, 3, 4, 5], seed, 3);
      const places = w.karts.filter((k) => k).map((k) => TRACKS[0].grid.findIndex((g) => g.x === k!.x && g.y === k!.y));
      expect([...places].sort()).toEqual([0, 1, 2, 3, 4, 5]);
      orders.add(places.join());
    }
    expect(orders.size).toBeGreaterThan(10);
  });

  it("puts the first grid place nearest the line", () => {
    const t = TRACKS[2];
    expect(gridAlong(t, 0)).toBeGreaterThan(gridAlong(t, 1));
    expect(gridAlong(t, 1)).toBeGreaterThan(gridAlong(t, 2));
  });
});

describe("placing and removing floats", () => {
  it("stands a float on the track in a lane, stopped, facing the way, keeping its laps", () => {
    const w = started([0, 1], OVAL);
    const k = w.karts[0]!;
    k.lap = 2;
    k.best = 900;
    k.vx = 300;
    k.item = ITEM_BOOST;
    placeKart(w, 0, 5000, 1);
    expect(k.along).toBeCloseTo(5000, 6);
    expect(k.d).toBe(LANE_GAP);
    expect(k.vx).toBe(0);
    expect(k.item).toBe(0);
    expect(k.lap).toBe(2);
    expect(k.best).toBe(900);
    // Kept on the road, and made if the slot was empty.
    const far = placeKart(w, 4, 5000, -3);
    expect(far.d).toBe(-(OVAL.half - 20));
    expect(w.karts[4]).toBe(far);
  });

  it("takes a float out with its churns and puddles", () => {
    const w = started([0, 1], OVAL);
    w.churns.push({ id: 1, owner: 0, along: 10, d: 0, life: 10 }, { id: 2, owner: 1, along: 10, d: 0, life: 10 });
    w.spills.push({ id: 3, owner: 0, x: 0, y: 0, life: 10 });
    removeKart(w, 0);
    expect(w.karts[0]).toBeNull();
    expect(w.churns.map((c) => c.id)).toEqual([2]);
    expect(w.spills).toHaveLength(0);
  });
});

describe("determinism", () => {
  it("gives the same race from the same seed and inputs", () => {
    const race = (seed: number): string => {
      const room = new LocalRoom(
        TRACKS[1],
        [0, 1, 2, 3, 4, 5].map((slot) => ({ slot, cpu: (["easy", "normal", "hard"] as const)[slot % 3] })),
        seed,
        2,
      );
      for (let i = 0; i < 60 * 40; i++) room.step();
      return JSON.stringify(frameOf(room.world));
    };
    expect(race(42)).toBe(race(42));
    expect(race(42)).not.toBe(race(43));
  });
});

describe("the local room", () => {
  it("applies queued inputs from their tick, and a press of use that came and went", () => {
    const room = new LocalRoom(OVAL, [{ slot: 0, cpu: null }], 1, 3);
    const w = room.world;
    const k = w.karts[0]!;
    room.input(0, w.go + 10, IN_GAS);
    for (let i = 0; i < w.go + 10; i++) room.step();
    expect(k.vx === 0 && k.vy === 0).toBe(true);
    room.step();
    expect(Math.hypot(k.vx, k.vy)).toBeGreaterThan(0);
    k.item = ITEM_BOOST;
    room.input(0, w.tick, IN_GAS | IN_USE);
    room.input(0, w.tick, IN_GAS);
    room.step();
    expect(k.boost).toBeGreaterThan(0);
    const f = room.frame();
    expect(f.e.length).toBeGreaterThan(0);
    expect(w.events).toHaveLength(0);
  });
});

describe("the basic CPU drivers", () => {
  it("have a skill per level, and drive nothing for an empty slot", () => {
    expect(Object.keys(SKILLS)).toEqual(["easy", "normal", "hard"]);
    const w = started([0], OVAL);
    expect(drive(newPilot("normal", 1), w, 3)).toBe(0);
  });

  it.each(TRACKS.map((t) => [t.name, t] as const))("race 8 round %s and all finish, in a sane time", (_, track) => {
    for (const seed of [7, 8]) {
      const st = cpuRace(["easy", "normal", "hard", "normal", "easy", "hard", "normal", "normal"], seed, track, 3);
      // Everyone finished, so nobody stuck; well inside the cap.
      expect(st.fin.every((f) => f > 0)).toBe(true);
      expect(st.ended).toBeLessThan(RACE_CAP_TICKS / 2);
      for (const best of st.best) {
        expect(best / 60).toBeGreaterThan(track.total / 900);
        expect(best / 60).toBeLessThan((track.total / 600) * 1.6);
      }
      expect(st.order).toHaveLength(8);
      expect(st.still / st.live).toBeLessThan(0.02);
      expect(st.pickups).toBeGreaterThan(10);
      expect(st.uses).toBeGreaterThan(5);
    }
  });

  it("drive a whole race with the same result from the same seed", () => {
    const a = cpuRace(["normal", "hard", "easy"], 3, TRACKS[2], 2);
    const b = cpuRace(["normal", "hard", "easy"], 3, TRACKS[2], 2);
    expect(a.fin).toEqual(b.fin);
    expect(a.order).toEqual(b.order);
  });
});

describe("the world's step", () => {
  it("does nothing once the race is over", () => {
    const w = started([0], OVAL);
    w.end = w.tick;
    const before = JSON.stringify(frameOf(w));
    stepWorld(w, [IN_GAS]);
    run(w, 5, [IN_GAS]);
    expect(JSON.stringify(frameOf(w))).toBe(before);
    expect(standings(w)).toEqual([0]);
  });
});
