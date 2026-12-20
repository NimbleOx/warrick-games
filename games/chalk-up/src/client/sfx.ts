/**
 * Chalk Up's sounds, synthesized on the kit's audio core: the cue's strike, balls clicking
 * together, cushion thumps, a ball rattling into a pocket, and short cues for fouls, your turn,
 * the shot clock and the end of a rack. Clicks and thumps follow how hard things met, and a break
 * can't stack dozens of them: only a few may start in any short stretch.
 */

import { noiseBurst, tone } from "@warrick/kit/client/audio";

/** The most collision sounds that may start in one window, and the window (ms). */
const MAX_HITS = 4;
const WINDOW_MS = 70;
let windowAt = 0;
let inWindow = 0;

function allowHit(): boolean {
  const now = performance.now();
  if (now - windowAt > WINDOW_MS) {
    windowAt = now;
    inWindow = 0;
  }
  if (inWindow >= MAX_HITS) return false;
  inWindow++;
  return true;
}

/** 0..1 from a speed in table units a second. */
const loud = (speed: number, full: number) => Math.min(1, Math.max(0, speed / full));

export const sfx = {
  /** The tip meets the cue ball. */
  strike(power: number) {
    const p = Math.min(1, Math.max(0, power));
    noiseBurst(0.05 + p * 0.03, 2600 + p * 2200, 0.12 + p * 0.25, "bandpass");
    tone(180 + p * 60, 0.07, 0.06 + p * 0.1, "sine", 90);
  },
  /** Two balls meet. */
  click(speed: number) {
    const v = loud(speed, 900);
    if (v < 0.02 || !allowHit()) return;
    const f = 2300 + v * 900 + Math.random() * 300;
    tone(f, 0.035 + v * 0.025, 0.05 + v * 0.22, "sine", f * 0.92);
    tone(f * 1.52, 0.02, 0.02 + v * 0.08, "triangle", f * 1.4);
    noiseBurst(0.02 + v * 0.015, 5200, 0.03 + v * 0.12, "highpass");
  },
  /** A ball meets a cushion. */
  cushion(speed: number) {
    const v = loud(speed, 900);
    if (v < 0.04 || !allowHit()) return;
    tone(120 + v * 40, 0.09 + v * 0.05, 0.05 + v * 0.16, "sine", 70);
    noiseBurst(0.06 + v * 0.04, 700 + v * 500, 0.04 + v * 0.12);
  },
  /** A ball drops: a knock on the jaw, then a rattle down into the pocket. */
  pot() {
    noiseBurst(0.05, 1800, 0.14, "bandpass");
    tone(320, 0.08, 0.1, "triangle", 150);
    tone(210, 0.12, 0.09, "sine", 120, 0.07);
    tone(160, 0.16, 0.07, "sine", 90, 0.15);
    noiseBurst(0.24, 600, 0.06);
  },
  foul() {
    tone(330, 0.16, 0.12, "triangle", 300);
    tone(247, 0.3, 0.12, "triangle", 210, 0.14);
  },
  yourTurn() {
    tone(660, 0.12, 0.1, "sine");
    tone(990, 0.22, 0.1, "sine", 990, 0.09);
  },
  /** The last seconds of the shot clock, once a second. */
  clockTick(urgent: boolean) {
    tone(urgent ? 1180 : 900, 0.05, urgent ? 0.09 : 0.05, "square", urgent ? 1180 : 900);
  },
  timeUp() {
    tone(440, 0.12, 0.1, "square", 440);
    tone(330, 0.28, 0.1, "square", 300, 0.13);
  },
  groups() {
    tone(587, 0.14, 0.09, "triangle");
    tone(880, 0.24, 0.09, "triangle", 880, 0.1);
  },
  win() {
    [523, 659, 784, 1046, 784, 1046].forEach((f, i) => tone(f, 0.24, 0.12, "triangle", f, i * 0.11));
    noiseBurst(0.4, 7000, 0.03, "highpass");
  },
  lose() {
    [392, 349, 311, 262].forEach((f, i) => tone(f, 0.3, 0.1, "triangle", f * 0.98, i * 0.16));
  },
};
