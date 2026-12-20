// The characters: small round acorn-folk. A soft gumdrop body in the player's colour with a paler
// belly, big eyes, stubby feet, short arms that reach for what they hold, and a brown acorn cap
// with a curly stem that lags behind as they move. All four share the silhouette and differ by
// colour. A pose is worked out from the `Char`'s own fields (and a little memory per character
// for strides, squash and blinks), so any world draws: a predicted one, a frame, a made-up one.
import { CHAR_H, IN_GRAB, INTRO_TICKS } from "../../shared/constants";
import { TUNE } from "../../shared/sim";
import type { Char, World } from "../../shared/types";
import { H_BOX, H_CHAR, H_HANG, H_LEDGE, H_NONE } from "../../shared/types";
import { type Ctx, clamp, disc, ellipse, hash, tint } from "./util";

/** What a character's view remembers between frames. */
export interface Memory {
  seen: boolean;
  x: number;
  y: number;
  air: number;
  vy: number;
  /** Stride phase, from distance run on the ground. */
  phase: number;
  /** When they last landed, and how hard (0–1). */
  landAt: number;
  landAmp: number;
  /** When they came back from being out (a pop), or −1. */
  popAt: number;
  lookX: number;
  lookY: number;
  stem: number;
  dead: number;
  /** Carried by someone on the last frame drawn (−1: no), to tell a throw from a fall. */
  by: number;
  /** Tumbling through the air after a toss or a throw, and how far round they've turned. */
  tumble: boolean;
  spin: number;
}

export function newMemory(): Memory {
  return {
    seen: false,
    x: 0,
    y: 0,
    air: 0,
    vy: 0,
    phase: 0,
    landAt: -1e9,
    landAmp: 0,
    popAt: -1e9,
    lookX: 1,
    lookY: 0,
    stem: 0,
    dead: 0,
    by: -1,
    tumble: false,
    spin: 0,
  };
}

/** Everything the drawing needs. Points are in the character's own frame: feet at 0, 0, up is −y. */
export interface Pose {
  x: number;
  y: number;
  color: string;
  face: number;
  sx: number;
  sy: number;
  bob: number;
  feet: [number, number, number, number];
  /** Back hand and front hand. */
  hands: [number, number, number, number];
  lookX: number;
  lookY: number;
  eyes: "open" | "blink" | "happy" | "wide";
  mouth: "smile" | "o" | "grin";
  stem: number;
  alpha: number;
  /** The body (arms, cap and all) turned this far about `pivot` above the feet, clockwise; feet stay put. */
  tilt: number;
  pivot: number;
  /** A hand on offer: how bright its glow is now (0: none). It's on the front hand. */
  offer: number;
}

/** A point given in a box's own turned frame, in the world. */
function onBox(b: { x: number; y: number; a: number }, hx: number, hy: number): [number, number] {
  const c = Math.cos(b.a);
  const s = Math.sin(b.a);
  return [b.x + hx * c - hy * s, b.y + hx * s + hy * c];
}

/**
 * The world point a character's hands are on, if they hold anything, in the sim's own frames: a
 * box carried overhead by its underside, a gripped box at `hx`, `hy` in the box's turned frame, a
 * carried teammate by their underside, a ledge's lip at `hx`, `hy` in the world, and a teammate
 * hung from at `hx`, `hy` from their centre (characters never turn).
 */
export function gripPoint(world: World, c: Char): [number, number] | null {
  if (c.hk === H_BOX) {
    const b = world.boxes[c.hi];
    if (!b) return null;
    if (world.level.boxes[b.def]?.carry) return [b.x, b.y + b.hh];
    return onBox(b, c.hx, c.hy);
  }
  if (c.hk === H_CHAR) {
    const t = world.chars[c.hi];
    return t ? [t.x, t.y + t.hh] : null;
  }
  if (c.hk === H_LEDGE) return [c.hx, c.hy];
  if (c.hk === H_HANG) {
    const t = world.chars[c.hi];
    return t ? [t.x + c.hx, t.y + c.hy] : null;
  }
  return null;
}

/**
 * Where a character's offered hand is (standing, grab held, hands empty: the sim's offer, in front
 * of them and `TUNE.offer` below their feet), or where a teammate hanging from it holds it; null
 * if they offer nothing and nobody hangs from their hand.
 */
export function offerPoint(world: World, c: Char): [number, number] | null {
  for (const o of world.chars) {
    // A grip that far below the body is on the hand.
    if (o !== c && o.dead === 0 && o.hk === H_HANG && o.hi === c.slot && o.hy > c.hh + 4) return [c.x + o.hx, c.y + o.hy];
  }
  const offering = c.dead === 0 && c.air === 0 && c.by < 0 && c.hk === H_NONE && (c.bits & IN_GRAB) !== 0 && Math.abs(c.vx) < 60;
  return offering ? [c.x + c.face * c.hw, c.y + c.hh + TUNE.offer] : null;
}

/** How far a hand reaches from its shoulder (they're stretchy, as needed). */
const REACH = 32;
const SHOULDER_Y = -18;
const SHOULDER_X = 10.5;

/** Works out a character's pose for this frame, and moves its memory on. */
export function pose(world: World, c: Char, m: Memory, color: string, now: number, dt: number): Pose {
  const t = now / 1000;
  const footY = c.y + c.hh;
  const grounded = c.air === 0 && c.by < 0;
  const moved = m.seen ? Math.hypot(c.x - m.x, footY - m.y) : 0;
  const jumped = moved > 80;
  if (!m.seen || jumped) {
    m.seen = true;
    m.lookX = c.face;
    m.lookY = 0;
    m.stem = 0;
  } else {
    if (grounded) m.phase += Math.abs(c.x - m.x) / 26;
    // A landing: from the air (long enough to count) to the ground.
    if (grounded && m.air > 6 && now - m.landAt > 120) {
      m.landAt = now;
      m.landAmp = clamp(Math.abs(m.vy) / 1400, 0.08, 0.26);
    }
  }
  if (m.dead > 0 && c.dead === 0) m.popAt = now;
  // Tossed or thrown: let go of from overhead, flying fast. They tumble until they land or catch hold.
  // (Its thrower passes through it until they're apart: `gi`, a body index, is its slot.)
  const flung = m.by >= 0 || world.chars.some((o) => o !== c && o.gi === c.slot);
  if (flung && c.by < 0 && c.air > 0 && Math.hypot(c.vx, c.vy) > 500) {
    m.tumble = true;
    m.spin = 0;
  }
  if (m.tumble && (c.air === 0 || c.hk !== H_NONE || c.by >= 0 || c.dead > 0 || jumped)) m.tumble = false;
  if (m.tumble) m.spin += dt * 12 * (Math.sign(c.vx) || c.face);
  m.by = c.by;
  m.x = c.x;
  m.y = footY;
  m.air = c.air;
  m.vy = c.vy;
  m.dead = c.dead;

  const face = c.face < 0 ? -1 : 1;
  const holding = gripPoint(world, c);
  const offer = holding ? null : offerPoint(world, c);
  const tumbling = m.tumble;
  const squeezed = Math.min(c.sq ?? 0, 4);
  const intro = world.tick < INTRO_TICKS;
  const happy = c.home || world.done !== null;
  const running = grounded && Math.abs(c.vx) > 25;
  const rising = !grounded && c.by < 0 && c.vy < -60;
  const falling = !grounded && c.by < 0 && c.vy > 220 && c.hk !== H_LEDGE && c.hk !== H_HANG && !tumbling;

  // Squash and stretch.
  let sy = 1;
  if (!grounded && c.by < 0 && c.hk !== H_LEDGE && c.hk !== H_HANG) sy = 1 + Math.min(0.13, Math.abs(c.vy) / 4200);
  const since = (now - m.landAt) / 1000;
  if (since < 0.45) sy *= 1 - m.landAmp * Math.exp(-since * 9) * Math.cos(since * 21);
  if (c.hk === H_BOX || c.hk === H_CHAR) sy *= 0.965;
  if (grounded && !running) sy *= 1 + Math.sin(t * 2.6 + c.slot * 1.3) * 0.014;
  if (c.hk === H_LEDGE || c.hk === H_HANG) sy *= 1.05;
  // Offering a hand: crouched at the edge. Squeezed by a mover: flattened, just before going out.
  if (offer && grounded) sy *= 0.88;
  if (squeezed) sy *= 1 - squeezed * 0.07;
  if (tumbling) sy = 0.92;
  let sx = 1 / Math.sqrt(sy);
  const pop = (now - m.popAt) / 1000;
  if (pop < 0.35) {
    // Back with a pop: from small, past full size, and settle.
    const k = pop / 0.35;
    const back = 1 + 2.2 * Math.pow(k - 1, 3) + 1.2 * Math.pow(k - 1, 2);
    sx *= back;
    sy *= back;
  }

  // Feet.
  let bob = 0;
  let feet: [number, number, number, number] = [-6.5, -3, 6.5, -3];
  const ph = m.phase * Math.PI;
  if (running) {
    const a = Math.sin(ph);
    const b = Math.cos(ph);
    feet = [-5 + a * 4.5 * face, -3 - Math.max(0, b) * 3.5, 5 - a * 4.5 * face, -3 - Math.max(0, -b) * 3.5];
    bob = -Math.abs(b) * 1.6;
  } else if (c.hk === H_LEDGE || c.hk === H_HANG) {
    const sw = Math.sin(t * 3 + c.slot) * 1.5;
    feet = [-3.5 + sw, -1, 3.5 + sw, -1.5];
  } else if (c.by >= 0) {
    feet = [-6, -5 + Math.sin(t * 13) * 1.6, 6, -5 + Math.sin(t * 13 + 2) * 1.6];
  } else if (tumbling) feet = [-4, -8, 4, -8];
  else if (offer && grounded) {
    // Braced: the back foot set behind, the front one at the edge.
    feet = [-face * 8.5, -2.5, face * 6, -2.5];
  } else if (rising) feet = [-4.5, -6, 4.5, -6.5];
  else if (falling) feet = [-5, -1, 5, -1.5];
  else if (!grounded) feet = [-5, -4, 5, -4];
  if (happy && grounded) bob = -Math.abs(Math.sin(t * 5.5 + c.slot)) * 3;

  // Hands: reach for what's held, else swing, flail or wave.
  // Leaning: forward over the edge to offer a hand, or round and round in a tumble.
  const tilt = tumbling ? m.spin : offer && grounded ? 0.3 * face : 0;
  const pivot = tumbling ? -20 : 0;
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  // A world point in the body's frame: scaled, bobbed and turned as it's drawn.
  const toLocal = (wx: number, wy: number): [number, number] => {
    const x = (wx - c.x) / sx;
    const y = (wy - footY) / sy - bob - pivot;
    return [x * ct + y * st, -x * st + y * ct + pivot];
  };
  const reach = (shx: number, tx: number, ty: number, most = REACH): [number, number] => {
    const dx = tx - shx;
    const dy = ty - SHOULDER_Y;
    const d = Math.hypot(dx, dy);
    if (d <= most) return [tx, ty];
    return [shx + (dx / d) * most, SHOULDER_Y + (dy / d) * most];
  };
  const back = -face * SHOULDER_X;
  const front = face * SHOULDER_X;
  let hands: [number, number, number, number];
  if (holding) {
    const [lx, ly] = toLocal(holding[0], holding[1]);
    if (c.hk === H_BOX && world.level.boxes[world.boxes[c.hi]?.def]?.carry) {
      const b = world.boxes[c.hi];
      const half = Math.min(b.hw * 0.6, 12);
      const l = reach(back, lx - half * face, ly);
      const r = reach(front, lx + half * face, ly);
      hands = [l[0], l[1], r[0], r[1]];
    } else if (c.hk === H_CHAR) {
      const l = reach(back, lx - 13 * face, ly - 9);
      const r = reach(front, lx + 13 * face, ly - 9);
      hands = [l[0], l[1], r[0], r[1]];
    } else {
      const l = reach(back, lx - 3 * face, ly);
      const r = reach(front, lx + 3 * face, ly);
      hands = [l[0], l[1], r[0], r[1]];
    }
  } else if (offer) {
    // Both hands down over the edge, the front one furthest: a long, stretchy reach.
    const [lx, ly] = toLocal(offer[0], offer[1]);
    const r = reach(front, lx, ly, 64);
    const l = reach(back, lx - 5 * face, ly - 6, 52);
    hands = [l[0], l[1], r[0], r[1]];
  } else if (tumbling) hands = [back - 7 * face, -30, front + 7 * face, -30];
  else if (c.by >= 0 || (happy && Math.sin(t * 2 + c.slot) > 0.4)) {
    const wave = Math.sin(t * 9 + c.slot) * 3;
    hands = [back - 4 * face, -31 + wave, front + 4 * face, -31 - wave];
  } else if (falling) {
    const fl = Math.sin(t * 16) * 4;
    hands = [back - 5 * face, -28 + fl, front + 5 * face, -28 - fl];
  } else if (rising) hands = [back - 2 * face, -9, front + 3 * face, -9];
  else if (running) {
    const a = Math.sin(ph) * 5;
    hands = [back - (a + 3) * face, -12, front + (a + 3) * face, -12];
  } else
    hands = [back - 4 * face, -11 + Math.sin(t * 2.6 + c.slot) * 0.6, front + 4 * face, -11 + Math.sin(t * 2.6 + c.slot) * 0.6];

  // Where the eyes look: at what's held, up at a grip, at the exit in the intro, else where they're going.
  let lx = face * 0.8 + clamp(c.vx / 500, -0.4, 0.4);
  let ly = clamp(c.vy / 900, -0.5, 0.7);
  if (holding) {
    const dx = holding[0] - c.x;
    const dy = holding[1] - (c.y - 4);
    const d = Math.hypot(dx, dy) || 1;
    lx = dx / d;
    ly = dy / d;
  } else if (offer) {
    lx = face * 0.5;
    ly = 0.85;
  } else if (intro) {
    const e = world.level.exit;
    lx = Math.sign(e.x + e.w / 2 - c.x) || face;
    ly = -0.15;
  }
  const k = 1 - Math.exp(-dt * 12);
  m.lookX += (lx - m.lookX) * k;
  m.lookY += (ly - m.lookY) * k;
  m.stem += (clamp(-c.vx / 380 + (c.by >= 0 ? 0.2 : 0), -0.7, 0.7) - m.stem) * (1 - Math.exp(-dt * 7));

  // Blinks: every few seconds, each on their own beat.
  const beat = 3.2 + hash(c.slot + 7) * 1.6;
  const blink = (t + hash(c.slot) * beat) % beat < 0.12;
  const eyes = happy ? "happy" : squeezed ? "blink" : falling || tumbling ? "wide" : blink ? "blink" : "open";
  const mouth = happy || c.by >= 0 ? "grin" : falling || rising || tumbling || squeezed ? "o" : "smile";

  return {
    x: c.x,
    y: footY,
    color,
    face,
    sx,
    sy,
    bob,
    feet,
    hands,
    lookX: m.lookX,
    lookY: m.lookY,
    eyes,
    mouth,
    stem: m.stem,
    alpha: 1,
    tilt,
    pivot,
    offer: offer && !world.chars.some((o) => o.hk === H_HANG && o.hi === c.slot) ? 0.65 + 0.35 * Math.sin(t * 6) : 0,
  };
}

/** The top of a character's head above their feet, for name tags. */
export const HEAD_TOP = CHAR_H + 12;

/** Draws a character. */
export function drawCritter(g: Ctx, p: Pose): void {
  const col = p.color;
  const dark = tint(col, -0.42);
  const deep = tint(col, -0.25);
  g.save();
  if (p.alpha < 1) g.globalAlpha = p.alpha;
  g.translate(p.x, p.y);
  g.scale(p.sx, p.sy);
  // A soft shadow on the ground.
  ellipse(g, 0, 0.5, 12, 2.6, "rgba(50, 30, 20, 0.18)");
  g.translate(0, p.bob);
  const f = p.face;

  // Feet, behind the body.
  ellipse(g, p.feet[0], p.feet[1], 6.2, 3.8, dark);
  ellipse(g, p.feet[2], p.feet[3], 6.2, 3.8, dark);
  ellipse(g, p.feet[0] - 1, p.feet[1] - 1, 2.6, 1.2, "rgba(255, 255, 255, 0.18)");
  ellipse(g, p.feet[2] - 1, p.feet[3] - 1, 2.6, 1.2, "rgba(255, 255, 255, 0.18)");

  if (p.tilt) {
    g.translate(0, p.pivot);
    g.rotate(p.tilt);
    g.translate(0, -p.pivot);
  }

  // The back arm.
  arm(g, -f * SHOULDER_X, p.hands[0], p.hands[1], tint(col, -0.12), dark);

  // The body: a soft gumdrop.
  g.beginPath();
  g.moveTo(-12, -4);
  g.bezierCurveTo(-15.5, -14, -15.5, -30, -9.5, -35.5);
  g.bezierCurveTo(-4, -40, 4, -40, 9.5, -35.5);
  g.bezierCurveTo(15.5, -30, 15.5, -14, 12, -4);
  g.bezierCurveTo(8, -0.5, -8, -0.5, -12, -4);
  g.closePath();
  const body = g.createRadialGradient(-4 * f, -28, 2, 0, -20, 24);
  body.addColorStop(0, tint(col, 0.28));
  body.addColorStop(0.6, col);
  body.addColorStop(1, deep);
  g.fillStyle = body;
  g.fill();
  g.strokeStyle = dark;
  g.lineWidth = 1.8;
  g.stroke();
  // The belly.
  ellipse(g, f * 1.2, -12.5, 8.6, 8.2, tint(col, 0.55));
  ellipse(g, f * 1.2, -15.5, 5.5, 3, "rgba(255, 255, 255, 0.22)");

  // The acorn cap, and its stem.
  stem(g, p.stem);
  g.beginPath();
  g.moveTo(-15.5, -32);
  g.bezierCurveTo(-16, -41, -8, -46, 0, -46);
  g.bezierCurveTo(8, -46, 16, -41, 15.5, -32);
  g.quadraticCurveTo(13, -29.5, 10.5, -31.5);
  g.quadraticCurveTo(8, -29, 5.5, -31);
  g.quadraticCurveTo(2.8, -28.6, 0, -30.8);
  g.quadraticCurveTo(-2.8, -28.6, -5.5, -31);
  g.quadraticCurveTo(-8, -29, -10.5, -31.5);
  g.quadraticCurveTo(-13, -29.5, -15.5, -32);
  g.closePath();
  const cap = g.createLinearGradient(0, -46, 0, -30);
  cap.addColorStop(0, "#a97447");
  cap.addColorStop(1, "#7a4c2c");
  g.fillStyle = cap;
  g.fill();
  g.strokeStyle = "#4a2c18";
  g.lineWidth = 1.6;
  g.stroke();
  // The cap's little scales.
  g.strokeStyle = "rgba(70, 40, 20, 0.45)";
  g.lineWidth = 1;
  for (let row = 0; row < 2; row++) {
    const y = -41 + row * 4.5;
    const n = row ? 6 : 4;
    const span = row ? 24 : 16;
    for (let k = 0; k < n; k++) {
      const x = -span / 2 + (k + 0.5) * (span / n);
      g.beginPath();
      g.arc(x, y, 2, 0.15 * Math.PI, 0.85 * Math.PI);
      g.stroke();
    }
  }
  g.fillStyle = "rgba(255, 230, 190, 0.35)";
  g.beginPath();
  g.ellipse(-5 * f, -42.5, 4.5, 1.5, -0.3 * f, 0, Math.PI * 2);
  g.fill();

  // The face, turned a little towards where they face.
  const ex = f * 2.4;
  eye(g, ex - 5, -24, p);
  eye(g, ex + 5, -24, p);
  ellipse(g, ex - 9.2, -18.6, 2.4, 1.6, "rgba(255, 120, 120, 0.45)");
  ellipse(g, ex + 9.2, -18.6, 2.4, 1.6, "rgba(255, 120, 120, 0.45)");
  mouth(g, ex, -17, p.mouth, dark);

  // The front arm, and the glow of a hand on offer.
  arm(g, f * SHOULDER_X, p.hands[2], p.hands[3], col, dark);
  if (p.offer > 0) {
    const [hx, hy] = [p.hands[2], p.hands[3]];
    const glow = g.createRadialGradient(hx, hy, 2, hx, hy, 15);
    glow.addColorStop(0, `rgba(255, 246, 200, ${0.75 * p.offer})`);
    glow.addColorStop(1, "rgba(255, 246, 200, 0)");
    g.fillStyle = glow;
    g.fillRect(hx - 15, hy - 15, 30, 30);
    g.strokeStyle = `rgba(255, 250, 235, ${0.9 * p.offer})`;
    g.lineWidth = 1.6;
    g.beginPath();
    g.arc(hx, hy, 6.5 + 2.5 * p.offer, 0, Math.PI * 2);
    g.stroke();
    disc(g, hx, hy, 3.9, dark);
    disc(g, hx, hy, 2.9, col);
  }
  g.restore();
}

function stem(g: Ctx, lag: number): void {
  g.save();
  g.translate(0, -45.5);
  g.rotate(lag);
  g.strokeStyle = "#5c3820";
  g.lineWidth = 2.8;
  g.lineCap = "round";
  g.beginPath();
  g.moveTo(0, 0);
  g.quadraticCurveTo(0.5, -4, 3, -6);
  g.quadraticCurveTo(5.5, -7.5, 4.6, -9.4);
  g.stroke();
  g.restore();
}

function arm(g: Ctx, shx: number, hx: number, hy: number, col: string, dark: string): void {
  g.lineCap = "round";
  g.strokeStyle = dark;
  g.lineWidth = 6.4;
  g.beginPath();
  g.moveTo(shx, SHOULDER_Y);
  g.quadraticCurveTo((shx + hx) / 2 + (hx - shx) * 0.1, (SHOULDER_Y + hy) / 2 + 2, hx, hy);
  g.stroke();
  g.strokeStyle = col;
  g.lineWidth = 4;
  g.stroke();
  disc(g, hx, hy, 3.9, dark);
  disc(g, hx, hy, 2.9, col);
}

function eye(g: Ctx, x: number, y: number, p: Pose): void {
  if (p.eyes === "happy" || p.eyes === "blink") {
    g.strokeStyle = "#2c1d16";
    g.lineWidth = 1.9;
    g.lineCap = "round";
    g.beginPath();
    if (p.eyes === "happy") g.arc(x, y + 1.5, 3.2, 1.15 * Math.PI, 1.85 * Math.PI);
    else g.arc(x, y - 1.5, 3.4, 0.2 * Math.PI, 0.8 * Math.PI);
    g.stroke();
    return;
  }
  const wide = p.eyes === "wide";
  const rx = wide ? 4.8 : 4.3;
  const ry = wide ? 6 : 5.4;
  ellipse(g, x, y, rx, ry, "#fffdf8");
  g.strokeStyle = "rgba(44, 29, 22, 0.55)";
  g.lineWidth = 0.9;
  g.beginPath();
  g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  g.stroke();
  const px = x + clamp(p.lookX, -1, 1) * (rx - 2.4);
  const py = y + clamp(p.lookY, -1, 1) * (ry - 2.6) + 0.4;
  const pr = wide ? 2.2 : 2.7;
  disc(g, px, py, pr, "#2c1d16");
  disc(g, px - 0.9, py - 1.1, 0.95, "#ffffff");
}

function mouth(g: Ctx, x: number, y: number, kind: Pose["mouth"], dark: string): void {
  g.lineCap = "round";
  if (kind === "o") {
    ellipse(g, x, y + 0.6, 1.8, 2.3, "#5a2a22");
    return;
  }
  if (kind === "grin") {
    g.beginPath();
    g.moveTo(x - 3.4, y - 0.4);
    g.quadraticCurveTo(x, y + 5, x + 3.4, y - 0.4);
    g.closePath();
    g.fillStyle = "#5a2a22";
    g.fill();
    ellipse(g, x, y + 2, 1.6, 0.9, "#ff8f88");
    return;
  }
  g.strokeStyle = dark;
  g.lineWidth = 1.5;
  g.beginPath();
  g.arc(x, y - 1, 2.6, 0.2 * Math.PI, 0.8 * Math.PI);
  g.stroke();
}
