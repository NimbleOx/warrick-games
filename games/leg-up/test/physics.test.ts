import { describe, expect, it } from "vitest";
import { DT } from "../src/shared/constants";
import {
  J_HOLD,
  J_PIN,
  J_ROPE,
  addJoint,
  boxInvInertia,
  ignorePair,
  newSpace,
  setBodies,
  stepSpace,
  type Space,
} from "../src/shared/physics";
import type { Body } from "../src/shared/types";

// The engine on its own, in small scenes: bodies first, the fixed solids last.
const G = 2200;

function box(x: number, y: number, w: number, h: number, mass: number, turns = true): Body {
  return {
    x,
    y,
    a: 0,
    vx: 0,
    vy: 0,
    w: 0,
    hw: w / 2,
    hh: h / 2,
    im: mass > 0 ? 1 / mass : 0,
    ii: mass > 0 && turns ? boxInvInertia(mass, w / 2, h / 2) : 0,
    fr: 0.6,
    re: 0,
  };
}

/** A solid by its left, top, width and height (and an angle, in degrees). */
function solid(x: number, y: number, w: number, h: number, deg = 0): Body {
  const b = box(x + w / 2, y + h / 2, w, h, 0);
  b.a = (deg * Math.PI) / 180;
  b.fr = 0.8;
  return b;
}

function scene(free: Body[], fixed: Body[]): Space {
  const s = newSpace(G);
  setBodies(s, [...free, ...fixed], free.length);
  return s;
}

function run(s: Space, ticks: number, each?: (s: Space, t: number) => void): void {
  for (let t = 0; t < ticks; t++) {
    each?.(s, t);
    stepSpace(s, DT);
  }
}

const ground = () => solid(-1000, 500, 3000, 40);

describe("the physics", () => {
  it("a box at rest stays at rest", () => {
    const b = box(100, 480, 40, 40, 1);
    const s = scene([b], [ground()]);
    run(s, 30);
    const x = b.x;
    const y = b.y;
    run(s, 600);
    expect(Math.abs(b.x - x)).toBeLessThan(0.01);
    expect(Math.abs(b.y - y)).toBeLessThan(0.05);
    expect(Math.abs(b.a)).toBeLessThan(0.001);
  });

  it("a tower of five crates stands for 10 s", () => {
    const crates = [0, 1, 2, 3, 4].map((i) => box(200, 480 - i * 40, 40, 40, 1));
    const s = scene(crates, [ground()]);
    run(s, 600);
    crates.forEach((c, i) => {
      expect(Math.abs(c.x - 200)).toBeLessThan(1);
      expect(Math.abs(c.y - (480 - i * 40))).toBeLessThan(2);
      expect(Math.abs(c.a)).toBeLessThan(0.02);
    });
  });

  it("four characters stacked head to foot stand for 10 s", () => {
    const chars = [0, 1, 2, 3].map((i) => {
      const c = box(300, 478 - i * 44, 28, 44, 1, false);
      c.grip = 1.5;
      c.run = 0;
      return c;
    });
    const s = scene(chars, [ground()]);
    run(s, 600);
    chars.forEach((c, i) => {
      expect(Math.abs(c.x - 300)).toBeLessThan(1);
      expect(Math.abs(c.y - (478 - i * 44))).toBeLessThan(1.5);
    });
  });

  it("friction holds a box on a 20° slope and lets it slide down a steep one", () => {
    // A slope through (0, 500), tipped clockwise (its right side lower).
    for (const [deg, slides] of [
      [20, false],
      [45, true],
    ] as const) {
      const rad = (deg * Math.PI) / 180;
      const slope = solid(-400, 480, 800, 40, deg);
      // Sit the box on the slope's top surface at its centre.
      const nx = Math.sin(rad);
      const ny = -Math.cos(rad);
      const b = box(slope.x + nx * 40, slope.y + ny * 40, 40, 40, 1);
      b.a = rad;
      const s = scene([b], [slope]);
      run(s, 20);
      const x0 = b.x;
      run(s, 120);
      if (slides) expect(b.x - x0).toBeGreaterThan(40);
      else expect(Math.abs(b.x - x0)).toBeLessThan(1);
    }
  });

  it("a plank across a gap stays put with two characters on it", () => {
    const left = solid(0, 400, 200, 200);
    const right = solid(340, 400, 200, 200);
    const plank = box(270, 392, 200, 16, 2);
    const a = box(220, 362, 28, 44, 1, false);
    const b = box(320, 362, 28, 44, 1, false);
    for (const c of [a, b]) {
      c.grip = 1.5;
      c.run = 0;
    }
    const s = scene([plank, a, b], [left, right]);
    run(s, 600);
    expect(Math.abs(plank.x - 270)).toBeLessThan(1);
    expect(Math.abs(plank.y - 392)).toBeLessThan(1);
    expect(Math.abs(plank.a)).toBeLessThan(0.01);
    expect(Math.abs(a.y - 362)).toBeLessThan(1);
    expect(Math.abs(b.y - 362)).toBeLessThan(1);
  });

  it("a lift carries a stack of two up without them sinking in, and sideways along with it", () => {
    for (const [vx, vy] of [
      [0, -120],
      [120, 0],
    ]) {
      const lift = box(300, 490, 120, 20, 0);
      const lower = box(300, 460, 40, 40, 1);
      const upper = box(300, 420, 40, 40, 1);
      const s = scene([lower, upper, lift], [ground()]);
      run(s, 30);
      // The worst either sinks into what it stands on; and how far they slide on the lift once it's
      // going (a crate's friction lets it slip a few units as the lift sets off at full speed).
      let worst = 0;
      let off0 = 0;
      let off1 = 0;
      run(s, 120, (_, t) => {
        lift.vx = vx;
        lift.vy = vy;
        worst = Math.max(worst, lower.y + 20 - (lift.y - 10), upper.y + 20 - (lower.y - 20));
        if (t === 30) off0 = lower.x - lift.x + (upper.x - lift.x);
        off1 = lower.x - lift.x + (upper.x - lift.x);
      });
      expect(worst).toBeLessThan(1.5);
      expect(Math.abs(off1 - off0)).toBeLessThan(0.5);
      expect(Math.abs(upper.x - lower.x)).toBeLessThan(2);
    }
  });

  it("a seesaw balances equal weights, tips to the heavier side and stops at its limit", () => {
    const tilt = (20 * Math.PI) / 180;
    const make = (left: number, right: number) => {
      const plank = box(500, 450, 240, 16, 2.4);
      const l = box(410, 422, 40, 40, left);
      const r = box(590, 422, 40, 40, right);
      const s = scene([plank, l, r], [ground()]);
      return { s, plank, pin: () => addPin(s, tilt) };
    };
    const addPin = (s: Space, t: number) => {
      const j = addJoint(s, J_PIN, -1, 0);
      j.ax = 500;
      j.ay = 450;
      j.lo = -t;
      j.hi = t;
      // Friction in the pivot, so equal weights (whose middle is above the pivot) stay balanced.
      j.torque = 60_000;
    };
    const even = make(1, 1);
    run(even.s, 300, () => even.pin());
    expect(Math.abs(even.plank.a)).toBeLessThan(0.02);
    const tips = make(1, 2);
    run(tips.s, 300, () => tips.pin());
    expect(tips.plank.a).toBeGreaterThan(tilt - 0.03);
    expect(tips.plank.a).toBeLessThan(tilt + 0.03);
    expect(Math.abs(tips.plank.x - 500)).toBeLessThan(1);
  });

  it("a rope keeps two bodies within its length while one hangs and swings from the other", () => {
    const ledge = solid(0, 300, 400, 300);
    const top = box(300, 278, 28, 44, 1, false);
    top.grip = 1.5;
    top.run = 0;
    const hanging = box(440, 300, 28, 44, 1, false);
    hanging.vx = 400;
    const s = scene([top, hanging], [ledge]);
    let worst = 0;
    let minX = 1e9;
    let maxX = -1e9;
    run(s, 300, () => {
      const j = addJoint(s, J_ROPE, 0, 1);
      j.len = 150;
      worst = Math.max(worst, Math.sqrt((hanging.x - top.x) ** 2 + (hanging.y - top.y) ** 2));
      minX = Math.min(minX, hanging.x);
      maxX = Math.max(maxX, hanging.x);
    });
    expect(worst).toBeLessThan(152);
    expect(maxX - minX).toBeGreaterThan(40);
    // The one on top is tugged a little as the rope snaps tight, then holds.
    expect(Math.abs(top.x - 300)).toBeLessThan(12);
  });

  it("a hold carries a box over a moving character, whose feet bear both", () => {
    const carrier = box(100, 478, 28, 44, 1, false);
    carrier.grip = 1.5;
    const load = box(100, 400, 40, 40, 1);
    const s = scene([carrier, load], [ground()]);
    let ok = true;
    run(s, 240, (s, t) => {
      carrier.run = t < 200 ? 200 : 0;
      const j = addJoint(s, J_HOLD, 0, 1);
      j.ay = -(22 + 20 + 2);
      j.hz = 8;
      j.damp = 1;
      j.force = 4 * G;
      j.up = 4;
      j.torque = 1e6;
      ignorePair(s, 0, 1);
      if (t > 60 && Math.abs(load.x - carrier.x) > 12) ok = false;
    });
    expect(ok).toBe(true);
    expect(carrier.x).toBeGreaterThan(500);
    expect(Math.abs(load.y - (carrier.y - 44))).toBeLessThan(3);
    // The carrier's contacts with the ground bear the load as well.
    let pn = 0;
    for (let i = 0; i < s.nContacts; i++) {
      const c = s.contacts[i];
      if (c.a === 0 || c.b === 0) pn += c.pn;
    }
    const force = pn / (DT / s.substeps);
    expect(force / G).toBeGreaterThan(1.9);
    expect(force / G).toBeLessThan(2.1);
  });

  it("a fast faller doesn't pass through a 20-thick solid", () => {
    for (const h of [16, 40]) {
      const b = box(100, 0, 40, h, 1);
      b.vy = 5000;
      const s = scene([b], [solid(0, 400, 200, 20)]);
      run(s, 120);
      expect(b.y).toBeLessThan(400);
    }
  });

  it("two runs give the same floats", () => {
    const go = () => {
      const crates = [0, 1, 2].map((i) => box(200 + i * 7, 300 - i * 50, 40, 40, 1));
      crates[1].a = 0.3;
      const s = scene(crates, [ground(), solid(260, 420, 40, 80, 30)]);
      run(s, 300);
      return crates.flatMap((c) => [c.x, c.y, c.a, c.vx, c.vy, c.w]);
    };
    expect(go()).toEqual(go());
  });
});
