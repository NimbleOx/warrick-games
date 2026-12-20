import { describe, expect, it } from "vitest";
import { KART_FIELDS, kartFromNumbers, kartToNumbers } from "../src/shared/protocol";
import { IN_GAS, TOW, TUNE, forwardSpeed, newKart, progress, stepKart, stepTow, type Kart, type World } from "../src/shared/sim";
import { OVAL, follow, place, run, started } from "./helpers";

/** A leader at 3000 along on the oval's straight, and a follower 200 behind it, `d` across. */
function pair(d: number): { w: World; lead: Kart; back: Kart } {
  const w = started([0, 1]);
  const lead = place(w, 0, 3000, 0, TUNE.topSpeed);
  const back = place(w, 1, 2800, d, TUNE.topSpeed);
  return { w, lead, back };
}

/** Both on the gas, each keeping to its own line, for `ticks`. */
const drive = (w: World, d: number, ticks: number): void => {
  run(w, ticks, (w) => [follow(w, 0, 0), follow(w, 1, d)]);
};

describe("the slipstream", () => {
  it("draws a float in line behind another up to it, and not one out of line", () => {
    const inLine = pair(0);
    drive(inLine.w, 0, 150);
    const outOfLine = pair(80);
    drive(outOfLine.w, 80, 150);
    const gap = (p: { lead: Kart; back: Kart }): number => progress(p.lead, OVAL) - progress(p.back, OVAL);
    expect(inLine.back.tow).toBeGreaterThan(0.9);
    expect(outOfLine.back.tow).toBe(0);
    expect(inLine.lead.tow).toBe(0);
    // Out of line it holds station; in line it gains.
    expect(Math.abs(gap(outOfLine) - 200)).toBeLessThan(5);
    expect(gap(inLine)).toBeLessThan(200 - 20);
    expect(forwardSpeed(inLine.back)).toBeGreaterThan(TUNE.topSpeed * 1.02);
  });

  it("eases up over half a second, and down when the float ahead is too far or too close", () => {
    const { w, back } = pair(0);
    stepTow(w);
    expect(back.tow).toBeCloseTo(1 / TOW.rise, 6);
    for (let i = 0; i < TOW.rise; i++) stepTow(w);
    expect(back.tow).toBe(1);
    // Too close: no tow (it's bumping, not drafting).
    back.along = w.karts[0]!.along - (TOW.near - 10);
    stepTow(w);
    expect(back.tow).toBeCloseTo(1 - 1 / TOW.fall, 6);
    back.along = w.karts[0]!.along - (TOW.far + 50);
    for (let i = 0; i < TOW.fall; i++) stepTow(w);
    expect(back.tow).toBe(0);
  });

  it("isn't had on the verge, and a finished float gives none", () => {
    const verge = pair(OVAL.half + 20);
    verge.lead.d = OVAL.half + 20;
    for (let i = 0; i < 40; i++) stepTow(verge.w);
    expect(verge.back.tow).toBe(0);
    const done = pair(0);
    done.lead.fin = 100;
    for (let i = 0; i < 40; i++) stepTow(done.w);
    expect(done.back.tow).toBe(0);
    done.back.fin = 100;
    done.lead.fin = 0;
    for (let i = 0; i < 40; i++) stepTow(done.w);
    expect(done.back.tow).toBe(0);
  });

  it("does nothing while boosting, spun out or on the verge", () => {
    const step = (setup: (k: Kart) => void, tow: number, d = 0): Kart => {
      const w = started([0]);
      const k = place(w, 0, 3000, d, 560);
      setup(k);
      k.tow = tow;
      for (let i = 0; i < 60; i++) stepKart(k, IN_GAS, OVAL, 3, 100 + i);
      return k;
    };
    for (const [setup, d] of [
      [(k: Kart) => (k.boost = 600), 0],
      [(k: Kart) => (k.spun = 600), 0],
      [() => {}, OVAL.half + 20],
    ] as const) {
      const a = step(setup, 0, d);
      const b = step(setup, 1, d);
      expect(b.x).toBe(a.x);
      expect(b.vx).toBe(a.vx);
    }
    // And on the road it does something.
    expect(step(() => {}, 1).vx).toBeGreaterThan(step(() => {}, 0).vx);
  });

  it("goes round the frame with the float", () => {
    const k = newKart(3, 10, 20, 0.5);
    k.tow = 0.7333;
    const n = kartToNumbers(k);
    expect(n).toHaveLength(KART_FIELDS);
    expect(KART_FIELDS).toBe(23);
    expect(kartFromNumbers(n).tow).toBeCloseTo(0.7333, 4);
  });
});
