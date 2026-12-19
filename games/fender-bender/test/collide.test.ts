import { mulberry32 } from "@warrick/kit/shared/rng";
import { describe, expect, it } from "vitest";
import {
  CAUSE_RAM,
  EV_BUMP,
  EV_HIT,
  EV_WALL,
  TUNE,
  collideKartKart,
  isAlive,
  newKart,
  packInput,
  type World,
} from "../src/shared/sim";
import { TOP_DECK, ofKind, place, run, started } from "./helpers";

const GAS = packInput(0, true, false, false);
const PI = Math.PI;

/** How far any kart is inside a wall or obstacle (0: none). */
function worstOverlap(w: World): number {
  let worst = 0;
  const r = TUNE.radius;
  for (const k of w.karts) {
    if (!isAlive(k)) continue;
    worst = Math.max(worst, r - k.x, r - k.y, k.x - (w.arena.w - r), k.y - (w.arena.h - r));
    for (const o of w.arena.obstacles) {
      if (o.kind === "circle") worst = Math.max(worst, o.r + r - Math.hypot(k.x - o.x, k.y - o.y));
      else {
        const cx = Math.max(o.x - o.hx, Math.min(o.x + o.hx, k.x));
        const cy = Math.max(o.y - o.hy, Math.min(o.y + o.hy, k.y));
        const inside = cx === k.x && cy === k.y;
        worst = Math.max(worst, inside ? r : r - Math.hypot(k.x - cx, k.y - cy));
      }
    }
  }
  return worst;
}

describe("walls and obstacles", () => {
  it("keep a kart in at top speed, and bounce it back", () => {
    for (const [x, y, a] of [
      [200, 750, PI],
      [2200, 750, 0],
      [1200, 200, -PI / 2],
      [1200, 1300, PI / 2],
    ]) {
      const w = started([0]);
      const k = place(w, 0, x, y, a, TUNE.topSpeed);
      const events = run(w, 40, [GAS]);
      expect(worstOverlap(w)).toBeLessThanOrEqual(1e-9);
      expect(ofKind(events, EV_WALL).length).toBeGreaterThan(0);
      // Bounced: moving away from the wall it hit at some point after.
      run(w, 1, [0]);
      expect(k.x).toBeGreaterThanOrEqual(TUNE.radius);
    }
  });

  it("keep a kart out of the dome, a pillar and a planter", () => {
    const dome = TOP_DECK.obstacles.find((o) => o.look === "dome")!;
    const pillar = TOP_DECK.obstacles.find((o) => o.look === "pillar")!;
    const planter = TOP_DECK.obstacles.find((o) => o.look === "planter")!;
    for (const o of [dome, pillar, planter]) {
      for (const a of [0, PI / 2, PI, -PI / 2, PI / 4]) {
        const w = started([0], TOP_DECK);
        place(w, 0, o.x - Math.cos(a) * 260, o.y - Math.sin(a) * 260, a, TUNE.topSpeed);
        for (let i = 0; i < 60; i++) {
          run(w, 1, [GAS]);
          expect(worstOverlap(w)).toBeLessThan(1e-6);
        }
      }
    }
  });

  it("keep eight karts driving at random in Top Deck", () => {
    const rng = mulberry32(99);
    const w = started([0, 1, 2, 3, 4, 5, 6, 7], TOP_DECK, 7, 60 * 120);
    let inputs: number[] = [];
    let worst = 0;
    for (let t = 0; t < 4000; t++) {
      if (t % 20 === 0) inputs = w.karts.map(() => packInput(rng() * 2 - 1, rng() < 0.8, rng() < 0.15, rng() < 0.05));
      run(w, 1, inputs);
      worst = Math.max(worst, worstOverlap(w));
    }
    expect(worst).toBeLessThan(0.5);
  });
});

describe("kart against kart", () => {
  it("pushes two overlapping karts apart and bounces them", () => {
    const a = newKart(0, 100, 100, 0);
    const b = newKart(1, 130, 100, PI);
    a.vx = 200;
    b.vx = -200;
    const bump = collideKartKart(a, b)!;
    expect(bump).not.toBeNull();
    expect(b.x - a.x).toBeCloseTo(2 * TUNE.radius, 6);
    expect(a.vx).toBeLessThan(0);
    expect(b.vx).toBeGreaterThan(0);
    expect(bump.power).toBe(400);
    expect(bump.rammer).toBeNull();
    expect(collideKartKart(newKart(0, 0, 0, 0), newKart(1, 41, 0, 0))).toBeNull();
  });

  it("spins a kart hit behind its middle from the side", () => {
    const a = newKart(0, 100, 100, 0);
    const b = newKart(1, 100 - 25, 100 + 30, -PI / 2); // Below and behind a, driving up into it.
    b.vy = -300;
    collideKartKart(a, b);
    expect(Math.abs(a.w)).toBeGreaterThan(0.5);
  });
});

describe("the ram rule", () => {
  /** Kart 0 at speed sa heading right into kart 1, which is moving at vb along +x. */
  function crash(sa: number, vb: number, bHeading = 0) {
    const w = started([0, 1]);
    const a = place(w, 0, 1000, 750, 0, sa);
    const b = place(w, 1, 1000 + 2 * TUNE.radius + 1, 750, bHeading, Math.abs(vb), vb < 0 ? PI : 0);
    const events = run(w, 2, [GAS, vb === 0 ? 0 : GAS]);
    return { w, a, b, events, hits: ofKind(events, EV_HIT) };
  }

  it("takes a heart off a kart rammed at 420 or more", () => {
    const { a, b, hits, events } = crash(450, 0);
    expect(b.hearts).toBe(2);
    expect(a.hearts).toBe(3);
    expect(hits).toEqual([[EV_HIT, 1, 0, CAUSE_RAM, 2, 0]]);
    expect(b.slip).toBeGreaterThan(0);
    expect(ofKind(events, EV_BUMP).length).toBe(1);
  });

  it("works the other way round", () => {
    const w = started([0, 1]);
    const a = place(w, 0, 1000, 750, PI, 0);
    const b = place(w, 1, 1000 + 2 * TUNE.radius + 1, 750, PI, 460);
    const hits = ofKind(run(w, 2, [0, GAS]), EV_HIT);
    expect(a.hearts).toBe(2);
    expect(b.hearts).toBe(3);
    expect(hits).toEqual([[EV_HIT, 0, 1, CAUSE_RAM, 2, 0]]);
  });

  it("doesn't hurt anyone below ramming speed", () => {
    const { a, b, hits } = crash(400, 0);
    expect(hits).toEqual([]);
    expect(a.hearts + b.hearts).toBe(6);
  });

  it("hurts nobody head-on at equal speed, or when the faster is less than 120 faster", () => {
    expect(crash(500, -500, PI).hits).toEqual([]);
    expect(crash(480, -380, PI).hits).toEqual([]);
    const { a, b, hits } = crash(520, -360, PI);
    expect(hits.length).toBe(1);
    expect(b.hearts).toBe(2);
    expect(a.hearts).toBe(3);
  });

  it("rams a kart from behind when closing fast enough", () => {
    const { b, hits } = crash(520, 100);
    expect(hits.length).toBe(1);
    expect(b.hearts).toBe(2);
  });

  it("needs the rammer's nose in the crash: sliding sideways into a kart isn't a ram", () => {
    const w = started([0, 1]);
    place(w, 0, 1000, 750, PI / 2, 480, 0);
    place(w, 1, 1000 + 2 * TUNE.radius + 1, 750, 0, 0);
    expect(ofKind(run(w, 2, []), EV_HIT)).toEqual([]);
  });

  it("costs no heart while the victim is safe", () => {
    const w = started([0, 1]);
    place(w, 0, 1000, 750, 0, 470);
    const b = place(w, 1, 1000 + 2 * TUNE.radius + 1, 750, 0, 0);
    b.safe = 30;
    expect(ofKind(run(w, 2, [GAS]), EV_HIT)).toEqual([]);
    expect(b.hearts).toBe(3);
  });
});
