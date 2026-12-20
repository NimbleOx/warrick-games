/**
 * The obstacle sections. A course is a few of these in a row, picked at random.
 *
 * **To add a section:** write a `SectionDef` and put it in `SECTIONS`. That's all: the sim only
 * knows the pieces (course.ts), the screen draws pieces by their `look`, the CPU runners find
 * their way by trying things out on the real course, and the tests and the measurements walk
 * this list. `build` lays the section from `b.x` on and leaves `b.x` at its end:
 *
 * - It starts on flat deck at y = 0 (the join before it, which has the checkpoint) and must end
 *   with `b.x` where the next join starts, so finish on a pit's far edge or a stretch of `flat`.
 * - `b.scale(easy, hard)` picks a number by the course's difficulty; `b.rand`, `b.int`, `b.chance`
 *   and `b.phase` draw from the section's own seeded random numbers. Use nothing else random.
 * - Keep it fair at every difficulty: a running jump clears about 189 across and 101 up held
 *   full, a hop (a tap) 117 and 48 (less with a margin, and less onto something higher; see
 *   `TUNE` in sim.ts), a pad's `bounce` of 900 throws a runner about 235 up, and a runner who
 *   falls goes back to the section's start.
 * - Don't leave a gap between two solid things that's narrower than a runner (36) but wider than
 *   25: a runner can lodge in it, touching both edges with neither under its feet.
 * - Nothing to stand on lower than 60 below the deck (y = 60), moving or tipped: the CPUs take a
 *   runner falling past 120 as gone into the sea.
 * - Make it need more than holding right (and jumping at every edge): a pit, a hazard that knocks
 *   a runner into one, or something to wait for. `npm run measure` shows how each section plays.
 * - Only + − × ÷ on numbers here (and the builder's helpers), so every browser builds the same.
 */

import { PI } from "@warrick/kit/shared/dmath";
import type { Builder } from "./course";

export interface SectionDef {
  /** Kept in the room's state: don't rename one that's live. */
  id: string;
  /** Shown as a runner reaches it. */
  name: string;
  build(b: Builder): void;
}

/** Stepping Stones: short platforms with pits between, some a step up or down. */
const stones: SectionDef = {
  id: "stones",
  name: "Stepping Stones",
  build(b) {
    const n = b.int(4, 5);
    let y = 0;
    for (let i = 0; i < n; i++) {
      let next = i < n - 1 && b.chance(b.scale(0.2, 0.6)) ? (b.chance(0.5) ? -40 : 36) : 0;
      // Never two steps up at once, from a low stone to a high one.
      if (next - y < -50) next = 0;
      const gap = b.rand(b.scale(90, 125), b.scale(115, 160));
      // A jump up onto a higher stone doesn't carry as far: nor does the gap.
      b.pit(next < y ? gap * 0.8 : gap);
      b.flat(b.rand(b.scale(170, 100), b.scale(230, 140)), next);
      y = next;
    }
    b.pit(b.rand(b.scale(90, 125), b.scale(115, 150)));
  },
};

/**
 * Sweepers: long blades turning through slots in islands, with pits between. Jump one as it lies
 * flat, or wait: a blade that catches you can throw you off.
 */
const sweepers: SectionDef = {
  id: "sweepers",
  name: "Sweepers",
  build(b) {
    const n = b.int(2, 3);
    const len = 340;
    for (let i = 0; i < n; i++) {
      if (i > 0) b.pit(b.rand(b.scale(60, 85), b.scale(80, 110)));
      const x0 = b.x;
      b.flat(len);
      const period = Math.round(b.rand(b.scale(200, 140), b.scale(230, 165)));
      b.bar({
        px: x0 + len / 2,
        py: -30,
        from: -118,
        to: 118,
        r: 9,
        period,
        phase: b.phase(period),
        dir: i % 2 ? -1 : 1,
        look: "sweeper",
      });
    }
  },
};

/**
 * Hammer Lane: hammers hung from a gantry, swinging across the deck at body height, with a pit
 * between each and the next: a hammer that catches you can knock you into one.
 */
const hammers: SectionDef = {
  id: "hammers",
  name: "Hammer Lane",
  build(b) {
    const n = b.int(2, 3) + (b.d > 0.7 ? 1 : 0);
    const gap = b.scale(360, 340);
    const pit = b.scale(50, 85);
    const x0 = b.x;
    const first = 230;
    b.flat(first + gap / 2 - pit / 2);
    for (let i = 0; i < n - 1; i++) {
      b.pit(pit);
      b.flat(i < n - 2 ? gap - pit : x0 + first + (n - 1) * gap + 130 - b.x);
    }
    if (n === 1) b.flat(130);
    for (let i = 0; i < n; i++) {
      const period = Math.round(b.rand(b.scale(190, 135), b.scale(215, 160)));
      b.bar({
        px: x0 + first + i * gap,
        py: -305,
        from: 150,
        to: 250,
        r: 7,
        head: 32,
        a0: PI / 2,
        amp: 1.15,
        period,
        phase: b.phase(period),
        look: "hammer",
      });
    }
  },
};

/**
 * Tipping Point: planks on pivots over a pit. They tip under whoever stands on them, so you come
 * off the far end low, and have to jump up to what's next.
 */
const tippers: SectionDef = {
  id: "tippers",
  name: "Tipping Point",
  build(b) {
    const n = b.int(2, 3);
    const half = 118;
    // Narrow enough to step over where a plank meets a deck: no runner lodges in it.
    const seam = 14;
    b.pit(seam);
    for (let i = 0; i < n; i++) {
      b.saw({ px: b.x + half, py: 0, half, max: b.scale(0.34, 0.44) });
      b.pit(half * 2);
      if (i === n - 1) b.pit(seam);
      else if (!b.chance(b.scale(0, 0.7))) {
        // A stone a step up between planks, on the gentler courses.
        b.pit(seam);
        b.flat(120, -Math.round(b.scale(24, 36)));
        b.pit(seam);
      } else b.pit(b.scale(56, 70));
    }
  },
};

/** Wrong Way: belts that carry you back, and one that hurries you on, with pits between. */
const belts: SectionDef = {
  id: "belts",
  name: "Wrong Way",
  build(b) {
    const n = 3;
    for (let i = 0; i < n; i++) {
      b.pit(b.rand(90, b.scale(110, 135)));
      const against = i !== 1;
      const speed = against ? -b.rand(b.scale(110, 150), b.scale(140, 180)) : b.rand(120, 170);
      b.flat(b.rand(260, 340), 0, "belt").belt = Math.round(speed);
    }
    b.pit(b.rand(90, b.scale(110, 130)));
  },
};

/**
 * Springboards: pads down in the pits that throw you up to a high ledge, and back down. The first
 * pad is too far out to walk onto: hop to it.
 */
const pads: SectionDef = {
  id: "pads",
  name: "Springboards",
  build(b) {
    const up = -110;
    // Up: a pad just below the deck, then the ledge.
    b.pit(b.scale(100, 110));
    b.flat(100, 34, "pad").bounce = 900;
    b.pit(b.scale(110, 150));
    b.flat(b.scale(260, 200), up);
    // Across: pad to pad, ledge to ledge.
    if (b.d > 0.4) {
      b.pit(90);
      b.flat(100, up + 60, "pad").bounce = 900;
      b.pit(b.scale(120, 150));
      b.flat(200, up);
    }
    // Down again.
    b.pit(80);
    b.flat(110, 30, "pad").bounce = 620;
    b.pit(b.scale(100, 130));
  },
};

/** Ferries: a platform that carries you over a wide pit, and a lift up to a ledge. */
const lifts: SectionDef = {
  id: "lifts",
  name: "Ferries",
  build(b) {
    const w = 130;
    const travel = 250;
    let period = Math.round(b.scale(280, 210));
    b.box({ x: b.x + 24, y: 0, w, h: 26, mx: travel, period, phase: b.phase(period), dwell: 0.14, look: "lift" });
    b.pit(24 + travel + w + 24);
    b.flat(200);
    const top = -130;
    period = Math.round(b.scale(240, 190));
    b.box({ x: b.x + 24, y: 0, w: 120, h: 26, my: top, period, phase: b.phase(period), dwell: 0.16, look: "lift" });
    b.pit(24 + 120 + 24);
    b.flat(220, top);
    // Down in two steps, to the deck.
    b.flat(120, top / 2);
    b.flat(60);
  },
};

/** Pelter: balls bowled along the deck at you (jump them), and on harder courses at head height too (don't). */
const pelter: SectionDef = {
  id: "pelter",
  name: "Pelter",
  build(b) {
    const len = 760;
    const x0 = b.x;
    b.flat(len);
    const speed = b.scale(250, 340);
    const period = Math.round(b.scale(120, 84));
    const life = Math.round(((len - 120) / speed) * 60);
    const phase = b.phase(period);
    b.cannon({ x: x0 + len - 40, y: -17, vx: -speed, r: 15, period, phase, life });
    if (b.d > 0.45) {
      // Head height, between the low ones: a runner in the air meets it.
      b.cannon({ x: x0 + len - 40, y: -112, vx: -speed, r: 15, period: period * 2, phase: phase + Math.round(period / 2), life });
    }
    // The housing the balls come out of, hung over the deck: runners go under it.
    b.box({ x: x0 + len - 44, y: -150, w: 44, h: 96, look: "block" });
  },
};

/**
 * Stampers: blocks that drop through slots in the deck and lift out again. Hop each slot while
 * its block is up; one that comes down on you knocks you into the slot.
 */
const stampers: SectionDef = {
  id: "stampers",
  name: "Stampers",
  build(b) {
    const n = b.int(2, 3) + (b.d > 0.6 ? 1 : 0);
    const slot = 96;
    const w = 72;
    const period = Math.round(b.scale(180, 125));
    // In a wave along the row on the gentler courses, at odds on the harder ones.
    const wave = b.phase(period);
    b.flat(150);
    for (let i = 0; i < n; i++) {
      const x = b.x;
      b.pit(slot);
      b.box({
        x: x + (slot - w) / 2,
        y: -470,
        w,
        h: 320,
        my: 300,
        period,
        phase: b.chance(b.d) ? b.phase(period) : wave + Math.round(i * period * 0.3),
        dwell: 0.3,
        look: "block",
      });
      b.flat(b.rand(b.scale(200, 150), b.scale(240, 180)));
    }
  },
};

/**
 * Lob Lane: guns hung high over the far end lob balls in arcs that come down across a lane with
 * pits in it. Watch where they fall, and cross each spot between balls: one that hits you can
 * knock you into a pit.
 */
const lobbers: SectionDef = {
  id: "lobbers",
  name: "Lob Lane",
  build(b) {
    const len = 840;
    const x0 = b.x;
    // Two pits, a third and two thirds of the way along.
    const pit = b.scale(70, 100);
    b.flat(len / 3 - pit / 2);
    b.pit(pit);
    b.flat(len / 3 - pit);
    b.pit(pit);
    b.flat(x0 + len - b.x);
    const n = b.d > 0.5 ? 4 : 3;
    const gx = x0 + len - 40;
    const gy = -430;
    // Up at `up`, falling at `g`: every ball reaches the runners' height after `t` seconds.
    const up = 200;
    const g = 1000;
    const t = 1.12;
    const period = Math.round(b.scale(110, 72));
    const base = b.phase(period);
    for (let k = 0; k < n; k++) {
      // Where this gun's balls come down, from the far end back.
      const at = 170 + ((len - 260) * (k + 0.5)) / n + b.rand(-30, 30);
      b.cannon({ x: gx, y: gy, vx: -at / t, vy: -up, g, r: 20, period, phase: base + Math.round((period * k) / n), life: 78 });
    }
    // The guns' housing, hung high over the far end.
    b.box({ x: gx - 40, y: gy - 50, w: 80, h: 70, look: "block" });
  },
};

/**
 * Treadmill: belts that run back the way you came, with a pit behind each and a hammer swinging
 * over it. Stand still and the belt carries you into the hammer, or off the back.
 */
const treadmill: SectionDef = {
  id: "treadmill",
  name: "Treadmill",
  build(b) {
    const n = b.int(2, 3);
    const speed = -Math.round(b.scale(70, 120));
    for (let i = 0; i < n; i++) {
      b.pit(b.scale(70, 95));
      const x0 = b.x;
      const len = b.scale(330, 290);
      b.flat(len, 0, "belt").belt = speed;
      const period = Math.round(b.rand(b.scale(210, 170), b.scale(230, 190)));
      b.bar({
        px: x0 + len / 2,
        py: -305,
        from: 150,
        to: 250,
        r: 7,
        head: 32,
        a0: PI / 2,
        amp: 1.15,
        period,
        phase: b.phase(period),
        look: "hammer",
      });
    }
    b.pit(b.scale(70, 95));
  },
};

export const SECTIONS: SectionDef[] = [
  stones,
  sweepers,
  hammers,
  tippers,
  belts,
  pads,
  lifts,
  pelter,
  stampers,
  lobbers,
  treadmill,
];

export function sectionById(id: string): SectionDef | undefined {
  return SECTIONS.find((s) => s.id === id);
}
