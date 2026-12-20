/**
 * Land Grab's sounds, synthesized on the kit's audio core. Quiet and few: a match is long and
 * busy, so only what concerns you makes a sound, and land changing hands is throttled.
 */

import { noiseBurst, tone } from "@warrick/kit/client/audio";

/** Land taken sounds at most this often (ms). */
const TAKE_MS = 420;
let takeAt = 0;

export const sfx = {
  /** An order went out: a soft click. */
  order: () => {
    tone(520, 0.06, 0.07, "triangle", 640);
  },
  /** Your borders moved out. */
  take: () => {
    const now = performance.now();
    if (now - takeAt < TAKE_MS) return;
    takeAt = now;
    tone(300 + Math.random() * 60, 0.09, 0.035, "sine", 420);
  },
  /** Someone declared war on you. */
  attacked: () => {
    tone(180, 0.35, 0.12, "sawtooth", 120);
    tone(240, 0.3, 0.06, "square", 160, 0.08);
    noiseBurst(0.25, 900, 0.08);
  },
  built: () => {
    tone(392, 0.12, 0.1, "triangle");
    tone(587, 0.2, 0.1, "triangle", 587, 0.08);
    noiseBurst(0.12, 2200, 0.05);
  },
  sail: () => {
    noiseBurst(0.45, 700, 0.07);
    tone(330, 0.3, 0.06, "sine", 260);
  },
  landed: (ok: boolean) => {
    if (ok) {
      noiseBurst(0.3, 1200, 0.08);
      tone(440, 0.16, 0.08, "triangle", 660, 0.05);
    } else tone(300, 0.4, 0.08, "triangle", 150);
  },
  truceOffer: () => {
    tone(660, 0.18, 0.08, "sine");
    tone(880, 0.24, 0.08, "sine", 880, 0.12);
  },
  truceOn: () => {
    [523, 659, 784].forEach((f, i) => tone(f, 0.22, 0.08, "sine", f, i * 0.08));
  },
  truceBreak: () => {
    tone(523, 0.2, 0.1, "triangle", 392);
    tone(392, 0.3, 0.1, "triangle", 262, 0.15);
  },
  out: () => {
    [392, 330, 262, 196].forEach((f, i) => tone(f, 0.3, 0.1, "triangle", f * 0.97, i * 0.14));
  },
  won: () => {
    [523, 659, 784, 1046, 784, 1046].forEach((f, i) => tone(f, 0.26, 0.12, "triangle", f, i * 0.11));
  },
  lost: () => {
    [440, 392, 349, 330].forEach((f, i) => tone(f, 0.32, 0.09, "sine", f, i * 0.16));
  },
  /** Each of the last ten seconds. */
  tick: (last: boolean) => tone(last ? 990 : 760, 0.08, 0.07, "sine"),
  /** A tap the rules turned down. */
  nope: () => tone(220, 0.12, 0.06, "square", 180),
};
