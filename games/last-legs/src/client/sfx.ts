/**
 * Last Legs' sounds, synthesized on the kit's audio core: springy little feet (a jump, a dive, a
 * landing), a bonk for a knock, a rubbery bump, a boing off a pad, a splash into the sea, a bell
 * for a checkpoint, the line and going through, a sad slide for going out, the countdown and its
 * last ticks, and a fairground fanfare for the match. `near` (0–1) is how close to the camera.
 */

import { noiseBurst, tone } from "@warrick/kit/client/audio";

export const sfx = {
  jump: () => tone(380, 0.14, 0.1, "triangle", 760),
  dive: () => {
    noiseBurst(0.16, 1800, 0.08, "bandpass");
    tone(520, 0.16, 0.07, "triangle", 260);
  },
  /** Feet down: a soft pat, firmer the faster (0–1). */
  land: (power: number) => {
    const v = 0.03 + power * 0.08;
    tone(150 + power * 50, 0.07, v, "sine", 90);
    noiseBurst(0.05, 500 + power * 600, v * 0.7);
  },
  /** Knocked flying by a hazard: a hollow bonk, louder for yours. */
  bonk: (power: number, near: number, mine: boolean) => {
    const v = mine ? 0.24 : near * (0.05 + power * 0.12);
    if (v < 0.01) return;
    tone(mine ? 300 : 340, 0.22, v, "square", 120);
    tone(780, 0.12, v * 0.5, "sine", 420, 0.02);
    noiseBurst(0.12, 1200, v * 0.6);
  },
  /** Two runners bumped. */
  bump: (power: number, near: number) => {
    const v = near * (0.04 + power * 0.12);
    if (v < 0.01) return;
    tone(170 + power * 40, 0.1, v, "sine", 80);
  },
  /** Off a springboard pad. */
  boing: (near: number, mine: boolean) => {
    const v = mine ? 0.14 : near * 0.07;
    if (v < 0.01) return;
    tone(220, 0.32, v, "triangle", 880);
    tone(440, 0.24, v * 0.4, "sine", 1320, 0.03);
  },
  /** Into the sea. */
  splash: (near: number, mine: boolean) => {
    const v = mine ? 0.3 : near * 0.12;
    if (v < 0.01) return;
    noiseBurst(0.55, 1400, v);
    noiseBurst(0.3, 3800, v * 0.5, "highpass");
    tone(200, 0.3, v * 0.4, "sine", 60);
  },
  /** Put back at the checkpoint. */
  respawn: () => {
    tone(440, 0.12, 0.09, "sine", 660);
    tone(660, 0.16, 0.09, "sine", 990, 0.08);
  },
  /** A new checkpoint: a little bell. */
  checkpoint: () => {
    tone(1320, 0.3, 0.06, "sine");
    tone(1980, 0.22, 0.03, "sine", 1980, 0.02);
  },
  /** Someone crossed the line. */
  line: (near: number) => {
    const v = 0.03 + near * 0.05;
    tone(990, 0.18, v, "triangle");
    tone(1320, 0.2, v, "triangle", 1320, 0.08);
  },
  /** You're through to the next round. */
  through: () => {
    [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.22, 0.12, "triangle", f, i * 0.09));
  },
  /** You're out of the match. */
  knockedOut: () => {
    tone(440, 0.3, 0.12, "triangle", 330);
    tone(330, 0.3, 0.12, "triangle", 247, 0.28);
    tone(247, 0.6, 0.12, "triangle", 165, 0.56);
  },
  /** The round is decided without you in it either way (watching). */
  over: () => {
    tone(1200, 0.3, 0.08, "square", 1200);
    tone(900, 0.5, 0.08, "square", 900, 0.3);
  },
  beep: () => tone(620, 0.14, 0.14, "sine"),
  go: () => {
    tone(930, 0.42, 0.18, "triangle");
    tone(1240, 0.34, 0.09, "sine", 1240, 0.04);
  },
  /** One of the last five seconds. */
  tick: (last: boolean) => tone(last ? 1100 : 880, 0.07, 0.09, "square"),
  /** You won the match. */
  win: () => {
    [523, 659, 784, 1046, 784, 1046, 1318].forEach((f, i) => tone(f, 0.26, 0.12, "triangle", f, i * 0.11));
  },
};
