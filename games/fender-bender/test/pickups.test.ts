import { describe, expect, it } from "vitest";
import {
  BOOST,
  EV_BLAST,
  EV_FIZZLE,
  EV_HIT,
  EV_KO,
  EV_PICKUP,
  EV_REFILL,
  EV_USE,
  ITEM_BOOST,
  ITEM_MINE,
  ITEM_NONE,
  ITEM_ROCKET,
  ITEM_SHIELD,
  MINE,
  PAD,
  ROCKET,
  SHIELD,
  TUNE,
  forwardSpeed,
  packInput,
  speedOf,
} from "../src/shared/sim";
import { OPEN, ofKind, place, run, started } from "./helpers";

const USE = packInput(0, false, false, true);
const GAS = packInput(0, true, false, false);
const GAS_USE = packInput(0, true, false, true);

/** A world with one pad at (1200, 750) holding `item`. */
function withPad(item: number, slots = [0]) {
  const w = started(slots, { ...OPEN, pads: [{ x: 1200, y: 750 }] });
  w.pads[0].item = item;
  return w;
}

describe("pads", () => {
  it("give their pickup to a kart driving over, and refill 5 to 7 s later", () => {
    const w = withPad(ITEM_ROCKET);
    const k = place(w, 0, 1100, 750, 0, 300);
    const events = run(w, 30, [GAS]);
    expect(k.item).toBe(ITEM_ROCKET);
    expect(ofKind(events, EV_PICKUP)).toEqual([[EV_PICKUP, 0, ITEM_ROCKET, 0]]);
    expect(w.pads[0].item).toBe(ITEM_NONE);
    expect(w.pads[0].refill).toBeGreaterThanOrEqual(PAD.refillMin - 30);
    expect(w.pads[0].refill).toBeLessThanOrEqual(PAD.refillMax);
    const refill = ofKind(run(w, PAD.refillMax, []), EV_REFILL);
    expect(refill.length).toBe(1);
    expect(w.pads[0].item).not.toBe(ITEM_NONE);
  });

  it("are left alone by a kart already holding something", () => {
    const w = withPad(ITEM_SHIELD);
    const k = place(w, 0, 1200, 750, 0);
    k.item = ITEM_MINE;
    run(w, 10, []);
    expect(k.item).toBe(ITEM_MINE);
    expect(w.pads[0].item).toBe(ITEM_SHIELD);
  });

  it("refill every pad, sooner or later, with something", () => {
    const w = started([0], { ...OPEN, pads: OPEN.spawns.map((s) => ({ x: s.x, y: s.y })) });
    expect(w.pads.every((p) => p.item !== ITEM_NONE)).toBe(true);
  });
});

describe("the use button", () => {
  it("uses the pickup on a press, once, and does nothing with an empty hand", () => {
    const w = started([0]);
    const k = place(w, 0, 1200, 750, 0);
    expect(ofKind(run(w, 5, [USE]), EV_USE)).toEqual([]);
    k.item = ITEM_SHIELD;
    // Held from before: not a press.
    run(w, 5, [USE]);
    expect(k.item).toBe(ITEM_SHIELD);
    run(w, 1, [0]);
    const events = run(w, 5, [USE]);
    expect(ofKind(events, EV_USE)).toEqual([[EV_USE, 0, ITEM_SHIELD]]);
    expect(k.item).toBe(ITEM_NONE);
  });
});

describe("Nitro", () => {
  it("drives at 860 for 1.6 s, which is ramming speed, then eases back", () => {
    const w = started([0]);
    const k = place(w, 0, 300, 750, 0, TUNE.topSpeed);
    k.item = ITEM_BOOST;
    run(w, 1, [GAS_USE]);
    expect(k.boost).toBe(BOOST.ticks);
    run(w, 30, [GAS]);
    expect(forwardSpeed(k)).toBeCloseTo(BOOST.speed, 0);
    expect(forwardSpeed(k)).toBeGreaterThan(TUNE.ramSpeed);
    run(w, BOOST.ticks - 31, [0]);
    expect(k.boost).toBe(1);
    expect(forwardSpeed(k)).toBeCloseTo(BOOST.speed, 0);
    run(w, 1, [0]);
    expect(k.boost).toBe(0);
    run(w, 60, [GAS]);
    expect(forwardSpeed(k)).toBeLessThan(BOOST.speed - 100);
  });
});

describe("Airbag", () => {
  it("takes the next hit without a heart (the kart is still thrown), then it's gone", () => {
    const w = started([0, 1]);
    const k = place(w, 0, 1200, 750, 0);
    place(w, 1, 1500, 750, 0);
    k.item = ITEM_SHIELD;
    run(w, 1, [USE]);
    expect(k.shield).toBe(SHIELD.ticks);
    // A Banger right under it.
    w.mines.push({ id: 99, owner: 1, x: 1200, y: 760, arm: 0, life: 100 });
    const events = run(w, 1, []);
    expect(ofKind(events, EV_HIT)).toEqual([[EV_HIT, 0, 1, ITEM_MINE, 3, 1]]);
    expect(k.hearts).toBe(3);
    expect(k.shield).toBe(0);
    expect(speedOf(k)).toBeGreaterThan(200);
    // The next one, once it's no longer safe, costs a heart.
    run(w, TUNE.safeTicks, []);
    w.mines.push({ id: 100, owner: 1, x: k.x, y: k.y, arm: 0, life: 100 });
    run(w, 1, []);
    expect(k.hearts).toBe(2);
  });

  it("runs out after 6 s", () => {
    const w = started([0]);
    const k = place(w, 0, 1200, 750, 0);
    k.item = ITEM_SHIELD;
    run(w, 1, [USE]);
    run(w, SHIELD.ticks - 1, []);
    expect(k.shield).toBe(1);
    run(w, 1, []);
    expect(k.shield).toBe(0);
  });
});

describe("Bottle Rocket", () => {
  it("flies straight ahead at 900 and blows up on a kart, a heart off it", () => {
    const w = started([0, 1]);
    const k = place(w, 0, 600, 750, 0);
    const v = place(w, 1, 1200, 750, PI_2);
    k.item = ITEM_ROCKET;
    run(w, 1, [USE]);
    expect(w.rockets.length).toBe(1);
    const r = w.rockets[0];
    const x0 = r.x;
    run(w, 10, []);
    expect(r.x - x0).toBeCloseTo((ROCKET.speed * 10) / 60, 0);
    const events = run(w, 60, []);
    expect(w.rockets.length).toBe(0);
    expect(ofKind(events, EV_BLAST).length).toBe(1);
    expect(ofKind(events, EV_HIT)).toEqual([[EV_HIT, 1, 0, ITEM_ROCKET, 2, 0]]);
    expect(v.hearts).toBe(2);
    expect(speedOf(v)).toBeGreaterThan(200);
    expect(v.w).not.toBe(0);
    expect(k.hearts).toBe(3);
  });

  it("spares the kart that fired it, even in the blast", () => {
    const w = started([0, 1]);
    const k = place(w, 0, 1000, 750, 0);
    place(w, 1, 1000 + 2 * TUNE.radius + 2, 750, 0);
    k.item = ITEM_ROCKET;
    const events = run(w, 3, [USE]);
    expect(ofKind(events, EV_BLAST).length).toBe(1);
    expect(k.hearts).toBe(3);
    expect(w.karts[1]!.hearts).toBe(2);
  });

  it("blows up on a wall, and after 2.2 s in the open", () => {
    const w = started([0]);
    const k = place(w, 0, 2200, 750, 0);
    k.item = ITEM_ROCKET;
    const events = run(w, 20, [USE]);
    expect(ofKind(events, EV_BLAST).length).toBe(1);
    expect(ofKind(events, EV_BLAST)[0][1]).toBeGreaterThan(2350);

    const big = started([0], { ...OPEN, w: 5000 });
    const j = place(big, 0, 100, 750, 0);
    j.item = ITEM_ROCKET;
    run(big, 1, [USE]);
    run(big, ROCKET.life - 2, []);
    expect(big.rockets.length).toBe(1);
    const late = run(big, 2, []);
    expect(ofKind(late, EV_BLAST).length).toBe(1);
  });

  it("bends a little towards a kart in front", () => {
    const w = started([0, 1]);
    const k = place(w, 0, 400, 750, 0);
    place(w, 1, 1000, 850, 0); // ahead, a little to the right (y down)
    k.item = ITEM_ROCKET;
    run(w, 1, [USE]);
    run(w, 20, []);
    expect(w.rockets.length).toBe(1);
    expect(w.rockets[0].a).toBeGreaterThan(0.05);
    // Off to the side (out of its cone), it flies straight.
    const s = started([0, 1]);
    const j = place(s, 0, 400, 750, 0);
    place(s, 1, 700, 1200, 0);
    j.item = ITEM_ROCKET;
    run(s, 1, [USE]);
    run(s, 10, []);
    expect(s.rockets[0].a).toBe(0);
  });
});

const PI_2 = Math.PI / 2;

describe("Banger", () => {
  it("drops behind the kart and arms after 0.75 s; before that a kart on it is safe", () => {
    const w = started([0, 1]);
    const k = place(w, 0, 1200, 750, 0);
    k.item = ITEM_MINE;
    run(w, 1, [USE]);
    expect(w.mines.length).toBe(1);
    const m = w.mines[0];
    expect(m.x).toBeLessThan(k.x - TUNE.radius);
    expect(m.owner).toBe(0);
    // Another kart parked on it before it arms: nothing.
    place(w, 1, m.x, m.y + 10, 0);
    run(w, MINE.arm - 2, []);
    expect(w.mines.length).toBe(1);
    expect(w.karts[1]!.hearts).toBe(3);
    const events = run(w, 2, []);
    expect(w.mines.length).toBe(0);
    expect(ofKind(events, EV_HIT)).toContainEqual([EV_HIT, 1, 0, ITEM_MINE, 2, 0]);
  });

  it("goes off under its owner too, but not while it sits still where it dropped it", () => {
    const w = started([0]);
    const k = place(w, 0, 1200, 750, 0);
    k.item = ITEM_MINE;
    run(w, 1, [USE]);
    run(w, MINE.arm + 30, []);
    expect(w.mines.length).toBe(1);
    place(w, 0, w.mines[0].x, w.mines[0].y, 0);
    const events = run(w, 1, []);
    expect(ofKind(events, EV_HIT)).toEqual([[EV_HIT, 0, 0, ITEM_MINE, 2, 0]]);
  });

  it("allows three per kart: a fourth takes the oldest away", () => {
    const w = started([0]);
    const k = place(w, 0, 300, 750, 0, 300);
    const ids: number[] = [];
    for (let i = 0; i < 4; i++) {
      k.item = ITEM_MINE;
      const drop = run(w, 1, [packInput(0, true, false, true)]);
      ids.push(w.mines[w.mines.length - 1].id);
      expect(ofKind(drop, EV_FIZZLE).length).toBe(i === 3 ? 1 : 0);
      run(w, 30, [GAS]);
    }
    expect(w.mines.length).toBe(3);
    expect(w.mines.map((m) => m.id)).toEqual(ids.slice(1));
  });

  it("fizzles out after 20 s", () => {
    const w = started([0], OPEN, 1, 60 * 60);
    w.mines.push({ id: 5, owner: 0, x: 600, y: 300, arm: 0, life: MINE.life });
    place(w, 0, 2000, 1200, 0);
    run(w, MINE.life - 1, []);
    expect(w.mines.length).toBe(1);
    expect(ofKind(run(w, 1, []), EV_FIZZLE)).toEqual([[EV_FIZZLE, 600, 300, 0]]);
    expect(w.mines.length).toBe(0);
  });

  it("is set off by a rocket, and by another blast", () => {
    const w = started([0, 1]);
    const k = place(w, 0, 600, 750, 0);
    place(w, 1, 2000, 300, 0);
    w.mines.push({ id: 7, owner: 1, x: 1000, y: 750, arm: 30, life: 1000 });
    w.mines.push({ id: 8, owner: 1, x: 1080, y: 750, arm: 30, life: 1000 });
    w.mines.push({ id: 9, owner: 1, x: 1600, y: 750, arm: 30, life: 1000 });
    k.item = ITEM_ROCKET;
    const events = run(w, 40, [USE]);
    // The rocket, the Banger it hit, and the one next to it; not the far one.
    expect(ofKind(events, EV_BLAST).map((e) => e[4])).toEqual([ITEM_ROCKET, ITEM_MINE, ITEM_MINE]);
    expect(w.mines.map((m) => m.id)).toEqual([9]);
  });
});

describe("knockouts from pickups", () => {
  it("credit a kart wrecked by its own Banger to whoever last hit it, within 4 s", () => {
    const w = started([0, 1]);
    const k = place(w, 0, 1200, 750, 0);
    place(w, 1, 2000, 300, 0);
    k.hearts = 1;
    k.hitBy = 1;
    k.hitAt = w.tick - 60;
    w.mines.push({ id: 1, owner: 0, x: 1200, y: 750, arm: 0, life: 100 });
    const events = run(w, 1, []);
    expect(ofKind(events, EV_KO)).toEqual([[EV_KO, 0, 1, ITEM_MINE]]);
    expect(w.karts[1]!.kos).toBe(1);
    expect(k.wrecks).toBe(1);
  });

  it("give nobody the point if that hit was more than 4 s ago", () => {
    const w = started([0, 1]);
    const k = place(w, 0, 1200, 750, 0);
    place(w, 1, 2000, 300, 0);
    k.hearts = 1;
    k.hitBy = 1;
    k.hitAt = w.tick - TUNE.creditTicks - 1;
    w.mines.push({ id: 1, owner: 0, x: 1200, y: 750, arm: 0, life: 100 });
    expect(ofKind(run(w, 1, []), EV_KO)).toEqual([[EV_KO, 0, -1, ITEM_MINE]]);
    expect(w.karts[1]!.kos).toBe(0);
    expect(k.kos).toBe(0);
  });
});
