import { describe, expect, it } from "vitest";
import {
  BOOST,
  CHURN,
  EV_CHURN_GONE,
  EV_HIT,
  EV_PICKUP,
  EV_SPILL_GONE,
  EV_USE,
  HIT,
  IN_GAS,
  IN_USE,
  ITEM_BOOST,
  ITEM_CHURN,
  ITEM_NONE,
  ITEM_SHIELD,
  ITEM_SPILL,
  PAD,
  SHIELD,
  SPILL,
  TUNE,
  churnPose,
  dealItem,
  forwardSpeed,
  hitKart,
  newWorld,
  speedOf,
} from "../src/shared/sim";
import { locate } from "../src/shared/tracks";
import { CRATED, OVAL, ofKind, place, run, started } from "./helpers";

const GAS = IN_GAS;
const USE = IN_GAS | IN_USE;

describe("Gold Top", () => {
  it("drives the float at 860 for 1.5 s, on the verge too, then bleeds back to top speed", () => {
    for (const d of [0, OVAL.half + 25]) {
      const w = started([0], OVAL);
      const k = place(w, 0, 2000, d, d ? TUNE.vergeTop : TUNE.topSpeed);
      k.item = ITEM_BOOST;
      const ev = run(w, 1, [USE]);
      expect(ofKind(ev, EV_USE)).toEqual([[EV_USE, 0, ITEM_BOOST]]);
      expect(k.item).toBe(ITEM_NONE);
      expect(k.boost).toBe(BOOST.ticks);
      run(w, 60, [USE]);
      expect(forwardSpeed(k)).toBeGreaterThan(BOOST.speed - 10);
      run(w, BOOST.ticks + 120, [GAS]);
      expect(k.boost).toBe(0);
      expect(forwardSpeed(k)).toBeLessThan((d ? TUNE.vergeTop : TUNE.topSpeed) + 40);
    }
  });

  it("is used on a press, not a hold", () => {
    const w = started([0], OVAL);
    const k = place(w, 0, 2000);
    k.item = ITEM_SHIELD;
    run(w, 1, [USE]); // pressed: used
    k.item = ITEM_BOOST;
    run(w, 30, [USE]); // still held: not used
    expect(k.item).toBe(ITEM_BOOST);
    run(w, 1, [GAS]);
    run(w, 1, [USE]);
    expect(k.item).toBe(ITEM_NONE);
  });
});

describe("Bubble Wrap", () => {
  it("takes the next hit within 8 s: nothing but the flashing", () => {
    const w = started([0], OVAL);
    const k = place(w, 0, 2000, 0, 500);
    k.item = ITEM_SHIELD;
    run(w, 1, [USE]);
    expect(k.shield).toBe(SHIELD.ticks);
    const v = speedOf(k);
    expect(hitKart(w, k, 1, ITEM_CHURN)).toBe(true);
    expect(w.events.at(-1)).toEqual([EV_HIT, 0, 1, ITEM_CHURN, 1]);
    expect(k.shield).toBe(0);
    expect(k.spun).toBe(0);
    expect(k.safe).toBe(HIT.safe);
    expect(speedOf(k)).toBe(v);
  });

  it("is gone after 8 s", () => {
    const w = started([0], OVAL);
    const k = place(w, 0, 2000);
    k.item = ITEM_SHIELD;
    run(w, 1, [USE]);
    run(w, SHIELD.ticks);
    expect(k.shield).toBe(0);
    hitKart(w, k, -1, ITEM_SPILL);
    expect(k.spun).toBe(HIT.spun);
  });
});

describe("a hit", () => {
  it("takes most of the speed, spins the float, cuts its engine for 1 s, then it flashes for 1.5 s", () => {
    const w = started([0], OVAL);
    const k = place(w, 0, 2000, 0, 600);
    expect(hitKart(w, k, 3, ITEM_SPILL)).toBe(true);
    expect(w.events.at(-1)).toEqual([EV_HIT, 0, 3, ITEM_SPILL, 0]);
    expect(speedOf(k)).toBeCloseTo(600 * HIT.keep, 6);
    expect(Math.abs(k.w)).toBe(HIT.spin);
    // No engine while spun: the gas does nothing, and it turns by itself (most of a turn).
    const v0 = speedOf(k);
    let turned = 0;
    for (let i = 0; i < HIT.spun - 1; i++) {
      const a0 = k.a;
      run(w, 1, [GAS]);
      turned += Math.atan2(Math.sin(k.a - a0), Math.cos(k.a - a0));
    }
    expect(speedOf(k)).toBeLessThan(v0);
    expect(Math.abs(turned)).toBeGreaterThan(Math.PI);
    // Flashing: can't be hit again.
    run(w, 1, [GAS]);
    expect(k.spun).toBe(0);
    expect(k.safe).toBe(HIT.safe);
    expect(hitKart(w, k, 3, ITEM_SPILL)).toBe(false);
    run(w, HIT.safe, [GAS]);
    expect(hitKart(w, k, 3, ITEM_SPILL)).toBe(true);
  });
});

describe("Runaway Churn", () => {
  it("rolls ahead along the track, drifts towards the float in front, and spins it out", () => {
    const w = started([0, 1], OVAL);
    const a = place(w, 0, 3000, -60, 300);
    const b = place(w, 1, 4200, 70, 0);
    a.item = ITEM_CHURN;
    const ev = run(w, 1, [USE]);
    expect(ofKind(ev, EV_USE)).toHaveLength(1);
    expect(w.churns).toHaveLength(1);
    const c = w.churns[0];
    expect(c.owner).toBe(0);
    expect(c.along).toBeGreaterThan(a.along);
    const rest = run(w, 120);
    expect(ofKind(rest, EV_HIT)).toEqual([[EV_HIT, 1, 0, ITEM_CHURN, 0]]);
    expect(b.spun).toBeGreaterThan(0);
    expect(a.spun).toBe(0);
    expect(w.churns).toHaveLength(0);
  });

  it("follows the track round a bend, staying inside the walls, and is gone after 4 s", () => {
    const w = started([0], OVAL);
    const k = place(w, 0, 19_000, 40, 0);
    k.item = ITEM_CHURN;
    run(w, 1, [USE]);
    const c = w.churns[0];
    let gone: number[][] = [];
    for (let i = 0; i < CHURN.life + 5 && w.churns.length; i++) {
      const p = churnPose(OVAL, c);
      expect(Math.abs(locate(OVAL, p.x, p.y, -1).d)).toBeLessThanOrEqual(OVAL.wall);
      gone = run(w, 1);
    }
    expect(ofKind(gone, EV_CHURN_GONE)).toHaveLength(1);
    // A bend's worth and more: 4 s at 1000.
    expect(c.along).toBeGreaterThan(19_000 + CHURN.speed * 3.9);
  });

  it("never hits the float that sent it, nor a flashing one", () => {
    const w = started([0, 1], OVAL);
    const a = place(w, 0, 3000, 0, 0);
    const b = place(w, 1, 3200, 0, 0);
    b.safe = 1000;
    w.churns.push({ id: 99, owner: 0, along: a.along, d: 0, life: 60 });
    const ev = run(w, 20);
    expect(ofKind(ev, EV_HIT)).toHaveLength(0);
    expect(a.spun + b.spun).toBe(0);
  });
});

describe("Spilt Milk", () => {
  it("drops a puddle behind; the next float through it spins out and the puddle goes", () => {
    const w = started([0, 1], OVAL);
    const a = place(w, 0, 3000, 0, 300);
    const b = place(w, 1, 2400, 0, 400);
    a.item = ITEM_SPILL;
    run(w, 1, [USE, GAS]);
    expect(w.spills).toHaveLength(1);
    const s = w.spills[0];
    expect(locate(OVAL, s.x, s.y, -1).along).toBeLessThan(a.along - SPILL.drop + 10);
    const ev = run(w, 180, [GAS, GAS]);
    expect(ofKind(ev, EV_HIT)).toEqual([[EV_HIT, 1, 0, ITEM_SPILL, 0]]);
    expect(ofKind(ev, EV_SPILL_GONE)).toEqual([[EV_SPILL_GONE, s.id, Math.round(s.x), Math.round(s.y), 1]]);
    expect(w.spills).toHaveLength(0);
    expect(b.spun + b.safe).toBeGreaterThan(0);
  });

  it("spares its owner at first, but not a lap later", () => {
    const w = started([0], OVAL);
    const k = place(w, 0, 3000);
    w.spills.push({ id: 7, owner: 0, x: k.x, y: k.y, life: SPILL.life });
    expect(ofKind(run(w, 60), EV_HIT)).toHaveLength(0);
    const later = run(w, SPILL.ownerSafe);
    expect(w.spills).toHaveLength(0);
    expect(ofKind(later, EV_HIT)).toEqual([[EV_HIT, 0, 0, ITEM_SPILL, 0]]);
    expect(k.safe).toBeGreaterThan(0);
  });

  it("keeps three per float (the oldest goes) and dries up after 30 s", () => {
    const w = started([0], OVAL);
    const k = place(w, 0, 3000, 0, 300);
    const gone: number[][] = [];
    for (let i = 0; i < 4; i++) {
      k.item = ITEM_SPILL;
      gone.push(...run(w, 1, [USE]));
      gone.push(...run(w, 20, [GAS]));
    }
    expect(w.spills).toHaveLength(3);
    const replaced = ofKind(gone, EV_SPILL_GONE);
    expect(replaced).toHaveLength(1);
    expect(replaced[0][4]).toBe(2);
    const later = run(w, SPILL.life, [GAS]);
    expect(w.spills).toHaveLength(0);
    expect(ofKind(later, EV_SPILL_GONE).map((e) => e[4])).toEqual([0, 0, 0]);
  });
});

describe("dealing", () => {
  function deal(place: number, racing: number, n = 4000, seed = 77): number[] {
    const w = newWorld(OVAL, [0], seed, 3);
    const counts = [0, 0, 0, 0, 0];
    for (let i = 0; i < n; i++) counts[dealItem(w, place, racing)]++;
    return counts;
  }

  it("never gives the leader a Churn, nor a float racing alone", () => {
    expect(deal(1, 8)[ITEM_CHURN]).toBe(0);
    expect(deal(1, 1)[ITEM_CHURN]).toBe(0);
    expect(deal(1, 2, 4000, 5)[ITEM_CHURN]).toBe(0);
  });

  it("gives the back more Gold Tops and Churns, the front more Spilt Milk and Bubble Wrap", () => {
    const front = deal(1, 8);
    const second = deal(2, 8);
    const back = deal(8, 8);
    expect(second[ITEM_CHURN]).toBeGreaterThan(0);
    expect(back[ITEM_BOOST]).toBeGreaterThan(front[ITEM_BOOST] * 2);
    expect(back[ITEM_CHURN]).toBeGreaterThan(second[ITEM_CHURN] * 2);
    expect(front[ITEM_SPILL]).toBeGreaterThan(back[ITEM_SPILL] * 2);
    expect(front[ITEM_SHIELD]).toBeGreaterThan(back[ITEM_SHIELD] * 1.5);
    // Everything turns up somewhere in the middle.
    const mid = deal(4, 8);
    for (const item of [ITEM_BOOST, ITEM_CHURN, ITEM_SPILL, ITEM_SHIELD]) expect(mid[item]).toBeGreaterThan(300);
  });
});

describe("crates", () => {
  it("gives a float with an empty hand a pickup, and comes back 3 s later", () => {
    const w = started([0, 1], CRATED);
    const c = CRATED.crates[0];
    const k = place(w, 0, c.along - 100, c.d, 400);
    place(w, 1, 100);
    const ev = run(w, 30, [GAS]);
    const got = ofKind(ev, EV_PICKUP);
    expect(got).toHaveLength(1);
    expect(got[0][1]).toBe(0);
    expect(got[0][2]).toBe(k.item);
    expect(k.item).not.toBe(ITEM_NONE);
    const crate = got[0][3];
    expect(CRATED.crates[crate].row).toBe(0);
    expect(w.pads[crate].refill).toBeGreaterThan(PAD.refill - 30);
    run(w, PAD.refill);
    expect(w.pads[crate].refill).toBe(0);
  });

  it("is left alone by a float already holding something", () => {
    const w = started([0], CRATED);
    const c = CRATED.crates[1];
    const k = place(w, 0, c.along, c.d);
    k.item = ITEM_SPILL;
    expect(ofKind(run(w, 5), EV_PICKUP)).toHaveLength(0);
    expect(w.pads.every((p) => p.refill === 0)).toBe(true);
  });

  it("goes to the floats in an order that turns with the tick, so no slot is favoured", () => {
    const winners: number[] = [];
    for (const offset of [0, 1, 8, 9]) {
      const w = started([0, 1], CRATED);
      const c = CRATED.crates[0];
      w.tick = 8 * 100 + offset;
      place(w, 0, c.along, c.d - 8);
      place(w, 1, c.along, c.d + 8);
      const got = ofKind(run(w, 1), EV_PICKUP).filter((e) => e[3] === 0);
      expect(got).toHaveLength(1);
      winners.push(got[0][1]);
    }
    expect(winners).toEqual([0, 1, 0, 1]);
  });
});
