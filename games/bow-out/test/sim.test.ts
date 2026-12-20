import { describe, expect, test } from "vitest";
import { ARENAS, GUARD_W, PLAT_H } from "../src/shared/arenas";
import {
  A_BOUNCE,
  A_HEAVY,
  A_PLAIN,
  A_SPLIT,
  BONES,
  BOUNCES,
  BOW_REACH,
  CRATE_FIRST,
  DODGE_TICKS,
  DRAW_FULL_TICKS,
  DRAW_MIN_TICKS,
  HEAD,
  HEAD_R,
  HIP,
  KNEE_F,
  MAX_HEALTH,
  MIN_POWER,
  NECK,
  NOCK_TICKS,
  PART_ARM,
  PART_DAMAGE,
  PART_HEAD,
  PART_LEG,
  PART_TORSO,
  POINTS,
  SPECIAL_KINDS,
  SPLIT_TICKS,
  STAND_H,
  ST_DOWN,
  ST_DUCK,
  ST_GONE,
  ST_HOP,
  ST_OUT,
  ST_STAND,
  WORLD_H,
  WORLD_W,
  aimAt,
  arcAt,
  chargeAt,
  impactScale,
  speedOf,
  type ArrowKind,
} from "../src/shared/constants";
import type { SimEvent } from "../src/shared/protocol";
import { Round, type Archer } from "../src/shared/sim";

const STILTS = ARENAS.findIndex((a) => a.id === "stilts");
const LINTEL = ARENAS.findIndex((a) => a.id === "lintel");
const TIGHTROPE = ARENAS.findIndex((a) => a.id === "tightrope");

type Ev<K extends SimEvent["e"]> = Extract<SimEvent, { e: K }>;

/** A round of `n` archers, each on the platform of their slot and on their own side, already open. */
function round(arena = STILTS, n = 2, seed = 7, sides?: number[]): Round {
  const r = new Round({ seed, arena, seats: Array.from({ length: n }, (_, i) => ({ slot: i, plat: i, side: sides?.[i] ?? i })) });
  r.open = true;
  return r;
}

/** Step `n` ticks, collecting what happened. */
function run(r: Round, n: number, into: SimEvent[] = []): SimEvent[] {
  for (let i = 0; i < n; i++) {
    r.step();
    into.push(...(r.frame().ev ?? []));
  }
  return into;
}

const of = <K extends SimEvent["e"]>(evs: SimEvent[], e: K) => evs.filter((x): x is Ev<K> => x.e === e);

type Spot = "head" | "chest" | "legs";

function spot(a: Archer, at: Spot): { x: number; y: number } {
  if (at === "head") return { x: a.px[HEAD], y: a.py[HEAD] };
  if (at === "legs") return { x: a.px[KNEE_F], y: a.py[KNEE_F] };
  return { x: (a.px[NECK] + a.px[HIP]) / 2, y: (a.py[NECK] + a.py[HIP]) / 2 };
}

/** The angle for `from` to hit the point (x, y) at `power`, allowing for where the arrow leaves the bow. */
function angleTo(from: Archer, x: number, y: number, power: number, kind: ArrowKind = from.held): number {
  const v = speedOf(power, kind);
  let ang = aimAt(x - from.px[NECK], y - from.py[NECK], v);
  for (let i = 0; i < 4 && ang !== null; i++) {
    ang = aimAt(x - (from.px[NECK] + Math.cos(ang) * BOW_REACH), y - (from.py[NECK] + Math.sin(ang) * BOW_REACH), v);
  }
  if (ang === null) throw new Error("out of reach");
  return ang;
}

/** Slot `by` draws fully and looses at `on`'s `at`; the round runs until the arrow has landed, and `after` ticks more. */
function shoot(r: Round, by: number, on: number, at: Spot, power = 1, after = 0): SimEvent[] {
  const p = spot(r.archers[on], at);
  const ang = angleTo(r.archers[by], p.x, p.y, power);
  expect(r.draw(by, ang, power)).toBe(true);
  const evs = run(r, DRAW_FULL_TICKS + 2);
  expect(r.loose(by, ang, power)).toBe(true);
  run(r, 2, evs);
  for (let i = 0; i < 600 && r.arrows.length; i++) run(r, 1, evs);
  return run(r, after, evs);
}

describe("the arena and the bodies", () => {
  test("every arena has a layout for two, three and four, inside the world and far enough apart", () => {
    for (const arena of ARENAS) {
      for (const n of [2, 3, 4] as const) {
        const { plats, blocks } = arena.layouts[n];
        expect(plats).toHaveLength(n);
        plats.forEach((p, i) => {
          expect(p.x - p.w / 2).toBeGreaterThan(40);
          expect(p.x + p.w / 2).toBeLessThan(WORLD_W - 40);
          expect(p.y).toBeGreaterThan(STAND_H + 200);
          expect(p.y + PLAT_H).toBeLessThan(WORLD_H - 100);
          // Well apart from the one before it: across, or (the corners of a four) up and down.
          if (i > 0) {
            const q = plats[i - 1];
            const across = p.x - p.w / 2 - (q.x + q.w / 2);
            expect(across).toBeGreaterThan(0);
            expect(across > 150 || Math.abs(p.y - q.y) > 250).toBe(true);
          }
        });
        // No block is in or under a platform, or hangs over one: only a guard wall stands on one, at its end.
        for (const b of blocks) {
          for (const p of plats) {
            const clear = b.x + b.w < p.x - p.w / 2 || b.x > p.x + p.w / 2;
            const wall = b.y + b.h === p.y && b.w === GUARD_W && (b.x === p.x - p.w / 2 || b.x + b.w === p.x + p.w / 2);
            expect(clear || wall).toBe(true);
          }
        }
      }
    }
  });

  test("archers start standing on their own platforms, facing the middle, the right height", () => {
    for (let arena = 0; arena < ARENAS.length; arena++) {
      for (const n of [2, 3, 4]) {
        const r = round(arena, n);
        run(r, 30);
        r.archers.forEach((a, i) => {
          const p = r.plats[i];
          expect(a.state).toBe(ST_STAND);
          expect(a.hp).toBe(MAX_HEALTH);
          expect(a.rootX).toBeCloseTo(p.x, 3);
          expect(a.rootY).toBe(p.y);
          if (p.x !== WORLD_W / 2) expect(a.face).toBe(p.x < WORLD_W / 2 ? 1 : -1);
          expect(p.y - (a.py[HEAD] - HEAD_R)).toBeCloseTo(STAND_H, 0);
          for (const b of BONES) expect(Math.hypot(a.px[b.b] - a.px[b.a], a.py[b.b] - a.py[b.a])).toBeCloseTo(b.len, 0);
        });
      }
    }
  });

  test("a slot with nobody in it is gone from the start", () => {
    const r = new Round({
      seed: 1,
      arena: STILTS,
      seats: [
        { slot: 0, plat: 0, side: 0 },
        { slot: 2, plat: 1, side: 2 },
      ],
    });
    expect(r.archers).toHaveLength(3);
    expect(r.archers[1].state).toBe(ST_GONE);
    expect(r.standing()).toEqual([0, 2]);
    expect(r.plats).toHaveLength(2);
    expect(r.frame().a).toHaveLength(3);
  });
});

describe("the bow", () => {
  test("nothing can be done before the round opens", () => {
    const r = round();
    r.open = false;
    expect(r.draw(0, -0.5, 1)).toBe(false);
    expect(r.dodge(0, "hop")).toBe(false);
    const evs = run(r, CRATE_FIRST[1] + 60);
    expect(evs).toEqual([]);
    expect(r.crates).toHaveLength(0);
  });

  test("a quick release waits for the draw's least time and goes at the least power", () => {
    const r = round();
    r.draw(0, -0.6, 1);
    r.loose(0, -0.6, 1);
    const evs = run(r, DRAW_MIN_TICKS);
    expect(of(evs, "shot")).toHaveLength(0);
    run(r, 2, evs);
    const [shot] = of(evs, "shot");
    expect(shot.by).toBe(0);
    expect(shot.pw).toBe(Math.round(chargeAt(DRAW_MIN_TICKS) * 100));
    expect(shot.pw).toBe(MIN_POWER * 100);
  });

  test("a full draw gives the power asked for, and no more than was asked", () => {
    for (const want of [1, 0.5]) {
      const r = round();
      r.draw(0, -0.6, want);
      run(r, DRAW_FULL_TICKS + 5);
      r.loose(0, -0.6, want);
      expect(of(run(r, 2), "shot")[0].pw).toBe(want * 100);
    }
  });

  test("a half-held draw is capped at its charge", () => {
    const r = round();
    const held = (DRAW_MIN_TICKS + DRAW_FULL_TICKS) / 2;
    r.draw(0, -0.6, 1);
    run(r, held);
    r.loose(0, -0.6, 1);
    const pw = of(run(r, 2), "shot")[0].pw;
    expect(pw).toBeGreaterThan(MIN_POWER * 100 + 10);
    expect(pw).toBeLessThan(90);
  });

  test("shots can't be spammed: the next draw waits for the nock", () => {
    const r = round();
    const evs: SimEvent[] = [];
    const at: number[] = [];
    // Ask to draw and loose on every tick.
    for (let i = 0; i < 300; i++) {
      r.draw(0, -0.6, 1);
      r.loose(0, -0.6, 1);
      r.step();
      const ev = r.frame().ev ?? [];
      if (ev.some((e) => e.e === "shot")) at.push(r.tick);
      evs.push(...ev);
    }
    expect(at.length).toBeGreaterThan(3);
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(NOCK_TICKS + DRAW_MIN_TICKS);
    expect(of(evs, "shot").every((s) => s.pw === MIN_POWER * 100)).toBe(true);
  });

  test("cancel lets the draw down", () => {
    const r = round();
    r.draw(0, -0.6, 1);
    run(r, 30);
    expect(r.archers[0].drawTicks).toBeGreaterThan(0);
    r.cancel(0);
    expect(r.archers[0].drawTicks).toBe(-1);
    expect(r.loose(0, -0.6, 1)).toBe(false);
    expect(of(run(r, 60), "shot")).toHaveLength(0);
  });

  test("an arrow flies the arc the preview draws", () => {
    const r = round();
    const ang = -0.9;
    r.draw(0, ang, 0.7);
    run(r, DRAW_FULL_TICKS + 2);
    r.loose(0, ang, 0.7);
    run(r, 1);
    const w = r.arrows[0];
    const start = { x: w.x, y: w.y, vx: w.vx, vy: w.vy };
    expect(Math.abs(Math.hypot(start.vx, start.vy) - speedOf(0.7))).toBeLessThan(15);
    run(r, 30);
    const want = arcAt(start.x, start.y, start.vx, start.vy, 0.5);
    expect(Math.hypot(w.x - want.x, w.y - want.y)).toBeLessThan(8);
  });

  test("bad numbers are refused", () => {
    const r = round();
    expect(r.draw(0, Number.NaN, 1)).toBe(false);
    expect(r.draw(0, 0, Number.POSITIVE_INFINITY)).toBe(false);
    expect(r.draw(9, 0, 1)).toBe(false);
  });
});

describe("hits", () => {
  test("an aimed arrow hits, hurts and sticks in the body", () => {
    const r = round();
    run(r, 20);
    const evs = shoot(r, 0, 1, "chest", 0.9);
    const [hit] = of(evs, "hit");
    expect(hit).toMatchObject({ by: 0, on: 1, kind: A_PLAIN, out: false });
    expect(hit.dmg).toBeGreaterThan(0);
    expect(r.archers[1].hp).toBe(MAX_HEALTH - hit.dmg);
    expect(hit.hp).toBe(r.archers[1].hp);
    expect(r.arrows).toHaveLength(0);
    // The stuck arrow is on the body and in a snapshot, as the event described it.
    expect(r.archers[1].stuck).toEqual([hit.bone, hit.u, hit.ang, A_PLAIN]);
    expect(r.snapshot(3).body[1]).toEqual([hit.bone, hit.u, hit.ang, A_PLAIN]);
    expect(hit.u).toBeGreaterThanOrEqual(0);
    expect(hit.u).toBeLessThanOrEqual(100);
  });

  test("the head is worth most, and a faster arrow hurts more", () => {
    expect(PART_DAMAGE[PART_HEAD]).toBeGreaterThan(PART_DAMAGE[PART_TORSO]);
    expect(PART_DAMAGE[PART_TORSO]).toBeGreaterThan(PART_DAMAGE[PART_LEG]);
    expect(PART_DAMAGE[PART_LEG]).toBeGreaterThan(PART_DAMAGE[PART_ARM]);
    expect(impactScale(1400)).toBeGreaterThan(impactScale(700));

    const head = round();
    run(head, 20);
    const h = of(shoot(head, 0, 1, "head", 1), "hit")[0];
    expect(h.part).toBe(PART_HEAD);
    const legs = round();
    run(legs, 20);
    const l = of(shoot(legs, 0, 1, "legs", 1), "hit")[0];
    expect(l.part).toBe(PART_LEG);
    expect(h.dmg).toBeGreaterThan(l.dmg * 2);
  });

  test("health gone: out, the body loose, and the other side is the last one standing", () => {
    const r = round();
    run(r, 20);
    const evs: SimEvent[] = [];
    for (let i = 0; i < 8 && r.archers[1].hp > 0; i++) evs.push(...shoot(r, 0, 1, "chest", 1, 120));
    const out = of(evs, "out");
    expect(out).toEqual([{ e: "out", on: 1, by: 0, how: "hit" }]);
    expect(of(evs, "hit").at(-1)).toMatchObject({ out: true, hp: 0 });
    expect(r.archers[1].state).toBe(ST_OUT);
    expect(r.standing()).toEqual([0]);
    expect(r.sidesStanding()).toEqual([0]);
    expect(r.health(1)).toBe(0);
    expect(r.health(0)).toBe(MAX_HEALTH);
    // They can't act any more.
    expect(r.draw(1, 0, 1)).toBe(false);
    expect(r.dodge(1, "hop")).toBe(false);
  });

  test("a body put out on its platform comes to rest on it, not through it", () => {
    const r = round();
    run(r, 20);
    for (let i = 0; i < 20 && r.archers[1].hp > 0; i++) shoot(r, 0, 1, "legs", 0.75, 60);
    expect(r.archers[1].state).toBe(ST_OUT);
    run(r, 240);
    const a = r.archers[1];
    const p = r.plats[1];
    expect(a.px[HIP]).toBeGreaterThan(p.x - p.w / 2);
    expect(a.px[HIP]).toBeLessThan(p.x + p.w / 2);
    for (let i = 0; i < POINTS; i++) {
      const over = a.px[i] > p.x - p.w / 2 && a.px[i] < p.x + p.w / 2;
      if (over) expect(a.py[i]).toBeLessThanOrEqual(p.y);
    }
  });

  test("an arrow sticks in a platform, and a block stops it", () => {
    const r = round();
    run(r, 20);
    const p = r.plats[1];
    const ang = angleTo(r.archers[0], p.x, p.y + PLAT_H / 2, 1);
    r.draw(0, ang, 1);
    run(r, DRAW_FULL_TICKS + 2);
    r.loose(0, ang, 1);
    const [stick] = of(run(r, 120), "stick");
    expect(stick.x).toBeGreaterThanOrEqual(p.x - p.w / 2 - 1);
    expect(stick.x).toBeLessThanOrEqual(p.x + p.w / 2 + 1);
    expect(r.stuck).toEqual([stick.x, stick.y, stick.ang, A_PLAIN]);
    expect(r.snapshot(1).stuck).toEqual(r.stuck);

    // The Lintel's block is between the two: the flat shot lands in it.
    const l = round(LINTEL);
    run(l, 20);
    const evs = shoot(l, 0, 1, "chest", 1, 120);
    const b = l.blocks[0];
    expect(of(evs, "hit")).toHaveLength(0);
    expect(of(evs, "stick")[0].x).toBeCloseTo(b.x, 0);
    expect(l.archers[1].hp).toBe(MAX_HEALTH);
  });

  test("a lobbed shot clears the block", () => {
    const l = round(LINTEL);
    run(l, 20);
    const t = spot(l.archers[1], "chest");
    const s = l.archers[0];
    const ang = aimAt(t.x - s.px[NECK], t.y - s.py[NECK], speedOf(1), true)!;
    l.draw(0, ang, 1);
    run(l, DRAW_FULL_TICKS + 2);
    l.loose(0, ang, 1);
    const evs = run(l, 400);
    // It comes down on or by the far platform, past the block.
    const landed = [...of(evs, "hit"), ...of(evs, "stick")];
    expect(landed).toHaveLength(1);
    expect(landed[0].x).toBeGreaterThan(l.blocks[0].x + l.blocks[0].w);
  });

  test("arrows pass through team-mates", () => {
    const r = round(STILTS, 2, 7, [0, 0]);
    run(r, 20);
    const evs = shoot(r, 0, 1, "chest", 1, 120);
    expect(of(evs, "hit")).toHaveLength(0);
    expect(r.archers[1].hp).toBe(MAX_HEALTH);
  });

  test("an arrow shot straight up comes back down on its archer", () => {
    const r = round();
    run(r, 20);
    r.draw(0, -Math.PI / 2, 0.2);
    run(r, DRAW_FULL_TICKS);
    r.loose(0, -Math.PI / 2, 0.2);
    const evs = run(r, 200);
    const [hit] = of(evs, "hit");
    expect(hit).toMatchObject({ by: 0, on: 0 });
    expect(r.archers[0].hp).toBeLessThan(MAX_HEALTH);
  });
});

describe("shoves and knock-downs", () => {
  test("the middle platform of three has a guard wall at each end, which stops the feet", () => {
    for (let arena = 0; arena < ARENAS.length; arena++) {
      const r = round(arena, 3);
      const mid = r.plats[1];
      const walls = r.blocks.filter((b) => b.y + b.h === mid.y && b.x >= mid.x - mid.w / 2 && b.x + b.w <= mid.x + mid.w / 2);
      expect(walls).toHaveLength(2);
      for (const dir of [-1, 1]) {
        // A shove that would carry them well past the edge.
        r.archers[1].rootVx = dir * 700;
        run(r, 40);
        const a = r.archers[1];
        expect(a.state).toBe(ST_STAND);
        expect(Math.abs(a.rootX - mid.x)).toBeLessThan(mid.w / 2 - GUARD_W);
        // The same shove takes an outer archer off their platform.
        r.archers[0].rootVx = dir * 700;
        run(r, 40);
        expect(r.archers[0].state).not.toBe(ST_STAND);
        // Back on their feet (or out) before the next go.
        run(r, 400);
        if (r.archers[0].state === ST_OUT) break;
      }
    }
  });

  test("a hit shoves an archer away from the shooter, and they walk back", () => {
    const r = round();
    run(r, 20);
    const home = r.plats[1].x;
    const evs = shoot(r, 0, 1, "chest", 1);
    expect(of(evs, "hit")).toHaveLength(1);
    let far = 0;
    for (let i = 0; i < 60; i++) {
      r.step();
      far = Math.max(far, r.archers[1].rootX - home);
    }
    expect(far).toBeGreaterThan(15);
    expect(far).toBeLessThan(r.plats[1].w / 2);
    expect(r.archers[1].state).toBe(ST_STAND);
    run(r, 200);
    expect(r.archers[1].rootX).toBeCloseTo(home, 3);
  });

  test("shoved past the edge, an archer falls and is out, to the shooter's credit", () => {
    const r = round();
    run(r, 20);
    const t = r.archers[1];
    const p = r.plats[1];
    // Standing near the far edge, and staying there.
    t.rootX = p.x + p.w / 2 - 12;
    t.calm = -100000;
    run(r, 40);
    const evs = shoot(r, 0, 1, "chest", 1, 300);
    expect(of(evs, "down")[0]).toMatchObject({ on: 1, by: 0 });
    expect(of(evs, "out")).toEqual([{ e: "out", on: 1, by: 0, how: "fall" }]);
    expect(t.state).toBe(ST_GONE);
    expect(t.hp).toBe(0);
    expect(r.standing()).toEqual([0]);
  });

  test("a head shot at full power knocks its target down, and they get back up", () => {
    const r = round();
    run(r, 20);
    const evs = shoot(r, 0, 1, "head", 1);
    expect(of(evs, "hit")[0]).toMatchObject({ part: PART_HEAD, down: true, out: false });
    const t = r.archers[1];
    expect(t.state).toBe(ST_DOWN);
    expect(r.draw(1, 0, 1)).toBe(false);
    expect(r.dodge(1, "hop")).toBe(false);
    run(r, 300, evs);
    expect(of(evs, "up")).toEqual([{ e: "up", on: 1 }]);
    expect(t.state).toBe(ST_STAND);
    expect(t.rootY).toBe(r.plats[1].y);
    expect(r.draw(1, 0, 1)).toBe(true);
  });

  test("a soft head shot hurts but doesn't knock down", () => {
    const r = round();
    run(r, 20);
    const evs = shoot(r, 0, 1, "head", 0.62, 60);
    expect(of(evs, "hit")[0]).toMatchObject({ part: PART_HEAD, down: false });
    expect(r.archers[1].state).toBe(ST_STAND);
  });

  test("an Anvil floors its target on a wide platform and knocks them off a narrow one", () => {
    const wide = round(STILTS);
    run(wide, 20);
    wide.archers[0].held = A_HEAVY;
    const a = shoot(wide, 0, 1, "chest", 1, 400);
    expect(of(a, "shot")[0].kind).toBe(A_HEAVY);
    expect(of(a, "hit")[0]).toMatchObject({ kind: A_HEAVY, down: true });
    expect(of(a, "out")).toHaveLength(0);
    expect(wide.archers[1].state).toBe(ST_STAND);

    const narrow = round(TIGHTROPE);
    run(narrow, 20);
    narrow.archers[0].held = A_HEAVY;
    const b = shoot(narrow, 0, 1, "chest", 1, 400);
    expect(of(b, "out")).toEqual([{ e: "out", on: 1, by: 0, how: "fall" }]);
  });

  test("an Anvil hits harder than an arrow at the same power", () => {
    const plain = round();
    run(plain, 20);
    const p = of(shoot(plain, 0, 1, "chest", 1), "hit")[0];
    const heavy = round();
    run(heavy, 20);
    heavy.archers[0].held = A_HEAVY;
    const h = of(shoot(heavy, 0, 1, "chest", 1), "hit")[0];
    expect(h.part).toBe(p.part);
    expect(h.dmg).toBeGreaterThan(p.dmg);
  });
});

describe("dodging", () => {
  /** Slot 0 shoots at slot 1's `at`; slot 1 dodges when the arrow is `lead` ticks away. */
  function dodged(at: Spot, kind: "hop" | "duck", lead = 14): { evs: SimEvent[]; r: Round } {
    const r = round();
    run(r, 20);
    const p = spot(r.archers[1], at);
    const ang = angleTo(r.archers[0], p.x, p.y, 1);
    r.draw(0, ang, 1);
    const evs = run(r, DRAW_FULL_TICKS + 2);
    r.loose(0, ang, 1);
    for (let i = 0; i < 120; i++) {
      const w = r.arrows[0];
      if (w && ((r.archers[1].px[NECK] - w.x) / w.vx) * 60 < lead) r.dodge(1, kind);
      run(r, 1, evs);
    }
    return { evs, r };
  }

  test("a duck lets a head shot go over", () => {
    const { evs, r } = dodged("head", "duck");
    expect(of(evs, "dodge")).toEqual([{ e: "dodge", on: 1, k: "duck" }]);
    expect(of(evs, "hit")).toHaveLength(0);
    expect(r.archers[1].hp).toBe(MAX_HEALTH);
  });

  test("a hop lets a leg shot go under", () => {
    const { evs, r } = dodged("legs", "hop");
    expect(of(evs, "hit")).toHaveLength(0);
    expect(r.archers[1].hp).toBe(MAX_HEALTH);
    expect(r.archers[1].state).toBe(ST_STAND);
    expect(r.archers[1].rootY).toBe(r.plats[1].y);
  });

  test("hit in the air, a hopper is knocked down", () => {
    const { evs, r } = dodged("chest", "hop", 4);
    const [hit] = of(evs, "hit");
    expect(hit.down).toBe(true);
    // It floors them; it doesn't finish them.
    run(r, 300, evs);
    expect(of(evs, "out")).toHaveLength(0);
    expect(r.archers[1].state).toBe(ST_STAND);
  });

  test("one cooldown for both, and it shows in the frame", () => {
    const r = round();
    expect(r.dodge(0, "duck")).toBe(true);
    expect(r.archers[0].state).toBe(ST_DUCK);
    expect(r.frame().a[0].cd).toBe(DODGE_TICKS);
    run(r, 50);
    expect(r.archers[0].state).toBe(ST_STAND);
    expect(r.dodge(0, "hop")).toBe(false);
    expect(r.dodge(0, "duck")).toBe(false);
    run(r, DODGE_TICKS - 50);
    expect(r.frame().a[0].cd).toBe(0);
    expect(r.dodge(0, "hop")).toBe(true);
    expect(r.archers[0].state).toBe(ST_HOP);
    // Up, and back down on the platform.
    let top = r.archers[0].rootY;
    for (let i = 0; i < 60; i++) {
      r.step();
      top = Math.min(top, r.archers[0].rootY);
    }
    expect(r.plats[0].y - top).toBeGreaterThan(70);
    expect(r.archers[0].state).toBe(ST_STAND);
    expect(r.archers[0].rootY).toBe(r.plats[0].y);
  });

  test("an archer can draw and loose while ducked or in the air", () => {
    for (const kind of ["hop", "duck"] as const) {
      const r = round();
      r.draw(0, -0.5, 1);
      run(r, DRAW_FULL_TICKS);
      r.dodge(0, kind);
      run(r, 5);
      r.loose(0, -0.5, 1);
      expect(of(run(r, 3), "shot")).toHaveLength(1);
    }
  });
});

describe("crates and special arrows", () => {
  /** Run until a crate is in the arena, then have slot 0 shoot it. */
  function claim(r: Round): SimEvent[] {
    const evs: SimEvent[] = [];
    for (let i = 0; i < CRATE_FIRST[1] + 5 && !r.crates.length; i++) run(r, 1, evs);
    expect(r.crates).toHaveLength(1);
    run(r, 200, evs);
    // Aim at where it will be when the arrow gets there: try a few flight times.
    const s = r.archers[0];
    for (let tries = 0; tries < 6 && r.crates.length; tries++) {
      const c = r.crates[0];
      const flight = Math.hypot(c.x - s.px[NECK], c.y - s.py[NECK]) / speedOf(1);
      const lead = (DRAW_FULL_TICKS + 3) / 60 + flight;
      const ang = angleTo(s, c.x0 + Math.sin(c.phase + 1.5 * lead) * 44, c.y + 62 * lead, 1);
      r.draw(0, ang, 1);
      run(r, DRAW_FULL_TICKS + 2, evs);
      r.loose(0, ang, 1);
      run(r, 60, evs);
    }
    return evs;
  }

  test("a crate drifts down, and shooting it gives a special arrow for the next shot", () => {
    const r = round();
    const evs = claim(r);
    const [crate] = of(evs, "crate");
    expect(crate.x).toBeGreaterThan(500);
    expect(crate.x).toBeLessThan(1100);
    const [got] = of(evs, "claim");
    expect(got.by).toBe(0);
    expect(SPECIAL_KINDS).toContain(got.kind);
    expect(r.crates).toHaveLength(0);
    expect(r.archers[0].held).toBe(got.kind);
    expect(r.frame().a[0].h).toBe(got.kind);

    // The next shot is the special, and then it's gone.
    r.draw(0, -0.5, 1);
    const more = run(r, DRAW_FULL_TICKS + 2);
    r.loose(0, -0.5, 1);
    run(r, 2, more);
    expect(of(more, "shot").at(-1)!.kind).toBe(got.kind);
    expect(r.archers[0].held).toBe(A_PLAIN);
  });

  test("an unclaimed crate drifts away, and another comes", () => {
    const r = round();
    const evs = run(r, 60 * 60);
    expect(of(evs, "lost").length).toBeGreaterThanOrEqual(1);
    expect(of(evs, "crate").length).toBeGreaterThanOrEqual(2);
    expect(of(evs, "crate")[0].id).not.toBe(of(evs, "crate")[1].id);
  });

  test("a Fork splits into three", () => {
    const r = round();
    run(r, 20);
    r.archers[0].held = A_SPLIT;
    r.draw(0, -1.1, 1);
    const evs = run(r, DRAW_FULL_TICKS + 2);
    r.loose(0, -1.1, 1);
    run(r, SPLIT_TICKS - 1, evs);
    expect(r.arrows).toHaveLength(1);
    run(r, 3, evs);
    expect(of(evs, "split")).toHaveLength(1);
    expect(r.arrows).toHaveLength(3);
    expect(new Set(r.arrows.map((w) => w.id)).size).toBe(3);
    expect(r.arrows.every((w) => w.kind === A_SPLIT && w.owner === 0)).toBe(true);
    // They fan out, and don't split again.
    const angles = r.arrows.map((w) => Math.atan2(w.vy, w.vx)).sort((a, b) => a - b);
    expect(angles[2] - angles[0]).toBeGreaterThan(0.1);
    run(r, 40, evs);
    expect(of(evs, "split")).toHaveLength(1);
  });

  test("a Skipper bounces three times, then sticks or leaves", () => {
    const r = round();
    run(r, 20);
    r.archers[0].held = A_BOUNCE;
    // Flat into the far platform's side wall and around the arena.
    const p = r.plats[1];
    const ang = angleTo(r.archers[0], p.x - p.w / 2, p.y + PLAT_H / 2, 1, A_BOUNCE);
    r.draw(0, ang, 1);
    const evs = run(r, DRAW_FULL_TICKS + 2);
    r.loose(0, ang, 1);
    run(r, 900, evs);
    const bounces = of(evs, "bounce");
    expect(bounces.length).toBeGreaterThanOrEqual(1);
    expect(bounces.length).toBeLessThanOrEqual(BOUNCES);
    expect(r.arrows).toHaveLength(0);
  });

  test("a Skipper comes back off the arena's side", () => {
    const r = round();
    run(r, 20);
    r.archers[1].held = A_BOUNCE;
    // The right-hand archer shoots at the wall behind them.
    r.draw(1, -0.3, 1);
    const evs = run(r, DRAW_FULL_TICKS + 2);
    r.loose(1, -0.3, 1);
    run(r, 20, evs);
    const [bounce] = of(evs, "bounce");
    expect(bounce.x).toBe(WORLD_W);
    expect(r.arrows[0].vx).toBeLessThan(0);
  });
});

describe("leaving, frames and snapshots", () => {
  test("a player who leaves is out and gone", () => {
    const r = round(STILTS, 3);
    r.remove(1);
    expect(r.frame().ev).toEqual([{ e: "out", on: 1, by: -1, how: "left" }]);
    expect(r.archers[1].state).toBe(ST_GONE);
    expect(r.standing()).toEqual([0, 2]);
    r.remove(1);
    expect(r.frame().ev).toBeUndefined();
  });

  test("a frame is whole numbers, and gives its events once", () => {
    const r = round(STILTS, 4);
    r.dodge(2, "hop");
    r.draw(0, -0.7, 1);
    run(r, 0);
    for (let i = 0; i < 70; i++) r.step();
    r.loose(0, -0.7, 1);
    for (let i = 0; i < 6; i++) r.step();
    const f = r.frame();
    expect(f.k).toBe(76);
    expect(f.a).toHaveLength(4);
    for (const a of f.a) {
      expect(a.p).toHaveLength(POINTS * 2);
      for (const v of [...a.p, a.s, a.hp, a.an, a.dr, a.cd, a.nk, a.h, a.f]) expect(Number.isInteger(v)).toBe(true);
    }
    expect(f.fl).toHaveLength(7);
    expect(f.fl.every(Number.isInteger)).toBe(true);
    expect(f.ev!.map((e) => e.e)).toEqual(["dodge", "shot"]);
    expect(r.frame().ev).toBeUndefined();
  });

  test("the frame shows the draw's charge and the nock", () => {
    const r = round();
    r.draw(0, -0.7, 1);
    // The draw begins on the first tick, at 0.
    run(r, DRAW_FULL_TICKS / 2 + 1);
    expect(r.frame().a[0].dr).toBe(50);
    expect(r.frame().a[0].an).toBe(-700);
    run(r, DRAW_FULL_TICKS);
    expect(r.frame().a[0].dr).toBe(100);
    r.loose(0, -0.7, 1);
    run(r, 1);
    const a = r.frame().a[0];
    expect(a.dr).toBe(0);
    expect(a.nk).toBe(NOCK_TICKS);
  });

  test("a snapshot has the arena and every archer's platform, and leaves the events for the frame", () => {
    const r = new Round({
      seed: 3,
      arena: LINTEL,
      seats: [
        { slot: 0, plat: 2, side: 0 },
        { slot: 1, plat: 0, side: 1 },
        { slot: 2, plat: 1, side: 2 },
      ],
    });
    r.open = true;
    r.dodge(0, "duck");
    const snap = r.snapshot(9);
    expect(snap.run).toBe(9);
    expect(snap.arena).toBe(LINTEL);
    expect(snap.plats).toEqual(ARENAS[LINTEL].layouts[3].plats);
    expect(snap.blocks).toEqual(ARENAS[LINTEL].layouts[3].blocks);
    expect(snap.on).toEqual([2, 0, 1]);
    expect(snap.f.ev).toBeUndefined();
    expect(snap.f.a[0].s).toBe(ST_DUCK);
    expect(r.frame().ev).toEqual([{ e: "dodge", on: 0, k: "duck" }]);
    // It's a copy.
    snap.plats[0].x = -1;
    expect(r.plats[0].x).not.toBe(-1);
  });
});

describe("whole rounds", () => {
  /** Every archer draws, looses and dodges at random for `ticks`. */
  function chaos(arena: number, n: number, seed: number, ticks: number): { r: Round; frames: string[]; evs: SimEvent[] } {
    const r = round(arena, n, seed);
    let s = seed * 2654435761;
    const rnd = () => {
      s = (Math.imul(s ^ (s >>> 15), 2246822507) + 0x9e3779b9) | 0;
      return ((s >>> 0) % 100000) / 100000;
    };
    const frames: string[] = [];
    const evs: SimEvent[] = [];
    for (let i = 0; i < ticks; i++) {
      for (let slot = 0; slot < n; slot++) {
        const roll = rnd();
        const other = r.archers[(slot + 1 + Math.floor(rnd() * (n - 1))) % n];
        const me = r.archers[slot];
        const ang = Math.atan2(other.py[NECK] - me.py[NECK] - 120 - rnd() * 200, other.px[NECK] - me.px[NECK]);
        if (roll < 0.05) r.draw(slot, ang, 0.4 + rnd() * 0.6);
        else if (roll < 0.08) r.loose(slot, ang, 0.4 + rnd() * 0.6);
        else if (roll < 0.085) r.dodge(slot, rnd() < 0.5 ? "hop" : "duck");
        else if (roll < 0.087) r.cancel(slot);
      }
      r.step();
      if (i % 3 === 2) {
        const f = r.frame();
        evs.push(...(f.ev ?? []));
        frames.push(JSON.stringify(f));
      }
    }
    return { r, frames, evs };
  }

  test("the same seed and inputs give the same round", () => {
    const a = chaos(LINTEL, 4, 11, 1500);
    const b = chaos(LINTEL, 4, 11, 1500);
    expect(a.frames).toEqual(b.frames);
    expect(a.evs.length).toBeGreaterThan(20);
  });

  test("a minute of chaos in every arena keeps every number sane", () => {
    let hits = 0;
    for (let arena = 0; arena < ARENAS.length; arena++) {
      for (const n of [2, 3, 4]) {
        const { r, evs } = chaos(arena, n, 100 + arena * 10 + n, 3600);
        hits += of(evs, "hit").length;
        expect(r.arrows.length).toBeLessThan(30);
        expect(r.stuck.length).toBeLessThanOrEqual(160);
        expect(r.crates.length).toBeLessThanOrEqual(1);
        for (const a of r.archers) {
          expect(a.hp).toBeGreaterThanOrEqual(0);
          expect(a.hp).toBeLessThanOrEqual(MAX_HEALTH);
          expect(a.stuck.length).toBeLessThanOrEqual(32);
          expect([...a.px, ...a.py, a.rootX, a.rootY, a.aim].every(Number.isFinite)).toBe(true);
          if (a.state === ST_GONE || a.state === ST_OUT) expect(a.hp).toBe(0);
          if (a.state === ST_STAND)
            expect(r.solids.some((s) => a.rootY === s.y0 && a.rootX >= s.x0 - 4 && a.rootX <= s.x1 + 4)).toBe(true);
          if (a.state !== ST_HOP && a.state !== ST_GONE) expect(a.py[HIP]).toBeLessThan(WORLD_H + 200);
        }
        // Everyone who went out is reported once.
        const outs = of(evs, "out").map((e) => e.on);
        expect(new Set(outs).size).toBe(outs.length);
        expect(outs.sort()).toEqual(r.archers.filter((a) => a.state === ST_OUT || a.state === ST_GONE).map((a) => a.slot));
      }
    }
    expect(hits).toBeGreaterThan(20);
  });
});
