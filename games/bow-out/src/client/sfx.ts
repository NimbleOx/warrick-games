/**
 * Bow Out's sounds, all synthesized on the kit's audio core: the bow creaking as it draws, the
 * twang of a loose, thuds and bonks by where an arrow lands, wood taking an arrow, a Skipper's
 * boing, balloons popping off a crate, hops and ducks, a sad slide for going out, and the
 * countdown and the round's and the match's ends.
 */

import { noiseBurst, tone } from "@warrick/kit/client/audio";
import { A_BOUNCE, A_HEAVY, A_SPLIT, PART_HEAD, PART_TORSO, type ArrowKind, type Part } from "../shared/constants";

export const sfx = {
  /** The draw creaking up as it charges (0–1). */
  creak: (charge: number) => {
    tone(110 + charge * 170, 0.09, 0.05, "sawtooth", 125 + charge * 190);
    noiseBurst(0.06, 700 + charge * 900, 0.04, "bandpass");
  },
  /** The bow's ready at full charge. */
  full: () => tone(1180, 0.08, 0.05, "sine", 1320),
  loose: (power: number, mine: boolean, kind: ArrowKind) => {
    const g = mine ? 1 : 0.55;
    tone(190 + power * 90, 0.22, 0.16 * g, "triangle", 70);
    noiseBurst(0.14 + power * 0.08, 2600 + power * 2400, 0.09 * g, "highpass");
    if (kind === A_HEAVY) tone(90, 0.3, 0.12 * g, "sine", 50);
    else if (kind === A_SPLIT) tone(620, 0.1, 0.05 * g, "square", 900, 0.05);
    else if (kind === A_BOUNCE) tone(330, 0.12, 0.06 * g, "sine", 520);
  },
  hit: (part: Part, mine: boolean) => {
    const g = mine ? 1 : 0.8;
    if (part === PART_TORSO) {
      tone(130, 0.18, 0.22 * g, "sine", 60);
      noiseBurst(0.12, 900, 0.16 * g);
    } else {
      tone(190, 0.12, 0.16 * g, "sine", 90);
      noiseBurst(0.08, 1300, 0.12 * g);
    }
  },
  /** A head shot: a hollow bonk and a ring. */
  head: () => {
    tone(620, 0.16, 0.2, "square", 300);
    tone(1240, 0.35, 0.08, "sine", 1180, 0.03);
    noiseBurst(0.06, 2400, 0.12, "bandpass");
  },
  /** An arrow thocking into wood or stone. */
  stick: (heavy: boolean) => {
    tone(heavy ? 150 : 260, 0.09, heavy ? 0.16 : 0.12, "triangle", heavy ? 70 : 140);
    noiseBurst(0.05, 1800, heavy ? 0.12 : 0.08, "bandpass");
  },
  bounce: () => tone(240, 0.22, 0.13, "sine", 640),
  split: () => {
    tone(880, 0.08, 0.06, "triangle", 1200);
    tone(660, 0.08, 0.05, "triangle", 980, 0.03);
  },
  crate: () => tone(520, 0.4, 0.04, "sine", 760),
  /** A crate claimed: three balloons popping and a little chime. */
  claim: (mine: boolean) => {
    for (let i = 0; i < 3; i++) noiseBurst(0.05, 5000, 0.18, "highpass");
    tone(990, 0.12, 0.08, "triangle", 990, 0.06);
    tone(1320, 0.2, mine ? 0.1 : 0.05, "triangle", 1320, 0.13);
  },
  hop: () => tone(300, 0.18, 0.1, "sine", 760),
  duck: () => tone(520, 0.14, 0.09, "sine", 200),
  down: () => {
    tone(220, 0.3, 0.1, "triangle", 90);
    noiseBurst(0.18, 600, 0.12);
  },
  land: () => noiseBurst(0.1, 500, 0.08),
  /** Out: a sad slide down. */
  out: (mine: boolean) => {
    const g = mine ? 1 : 0.6;
    tone(392, 0.22, 0.1 * g, "sawtooth", 370);
    tone(370, 0.22, 0.1 * g, "sawtooth", 349, 0.22);
    tone(349, 0.6, 0.1 * g, "sawtooth", 233, 0.44);
  },
  beep: () => tone(620, 0.14, 0.15, "sine"),
  go: () => {
    tone(930, 0.35, 0.18, "triangle");
    tone(1240, 0.3, 0.1, "sine", 1240, 0.04);
  },
  roundWon: () => [660, 880, 1100].forEach((f, i) => tone(f, 0.22, 0.12, "triangle", f, i * 0.09)),
  roundLost: () => {
    tone(440, 0.25, 0.1, "triangle", 392);
    tone(330, 0.4, 0.1, "triangle", 300, 0.2);
  },
  roundDraw: () => {
    tone(520, 0.2, 0.1, "triangle");
    tone(520, 0.25, 0.1, "triangle", 520, 0.22);
  },
  matchWon: () => [523, 659, 784, 1046, 784, 1046].forEach((f, i) => tone(f, 0.24, 0.13, "triangle", f, i * 0.11)),
  matchLost: () => [523, 466, 392, 330].forEach((f, i) => tone(f, 0.3, 0.1, "triangle", f * 0.97, i * 0.16)),
};

export function hitSound(part: Part, mine: boolean): void {
  if (part === PART_HEAD) sfx.head();
  else sfx.hit(part, mine);
}
