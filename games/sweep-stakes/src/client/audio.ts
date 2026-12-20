// Sweep Stakes' sounds, made from the kit's synthesized tones and noise bursts: earthy digs and
// thumps, a wooden tap for a stake, brittle ice for a freeze, a caw for the magpie. The kit's
// `tone` and `noiseBurst` do nothing while audio is locked or muted.
import { noiseBurst, tone } from "@warrick/kit/client/audio";
import type { AttackKind } from "../shared/protocol";

/** Run a sound, and never let one break the game. */
function safe(play: () => void): void {
  try {
    play();
  } catch {
    // Audio is decoration.
  }
}

/** A short, brittle shimmer of ice, starting `delay` seconds from now. */
function ice(delay: number, gain: number): void {
  [2600, 3300, 2250, 3900].forEach((f, i) => tone(f, 0.07, gain, "sine", f * 1.1, delay + i * 0.045));
}

export const sfx = {
  /** We dug a cell (played at once, before the server answers): a soft spade into soil. */
  dig(): void {
    safe(() => {
      noiseBurst(0.05, 650, 0.12);
      tone(150, 0.05, 0.07, "triangle", 95);
    });
  },
  /** Cells opened: more cells, a longer, brighter crumble and a rising pluck. */
  spread(cells: number): void {
    safe(() => {
      const n = Math.max(1, Math.min(cells, 40));
      noiseBurst(0.05 + n * 0.006, 800 + n * 45, 0.07 + Math.min(0.1, n * 0.004));
      const base = 330 + Math.min(n, 30) * 12;
      tone(base, 0.07, 0.06, "triangle", base * 1.4);
      if (n >= 6) tone(base * 1.5, 0.08, 0.05, "triangle", base * 2, 0.05);
      if (n >= 15) tone(base * 2, 0.1, 0.045, "square", base * 2.5, 0.1);
    });
  },
  /** A stake knocked in, or pulled up. */
  flag(on: boolean): void {
    safe(() => {
      if (on) {
        tone(620, 0.04, 0.08, "square", 760);
        noiseBurst(0.03, 2600, 0.05, "highpass");
        tone(310, 0.05, 0.06, "triangle", 280, 0.03);
      } else tone(760, 0.06, 0.06, "square", 480);
    });
  },
  refused(): void {
    safe(() => tone(140, 0.08, 0.07, "square", 115));
  },
  /** We hit a mine: a muffled thud, then the board icing over. */
  boom(): void {
    safe(() => {
      noiseBurst(0.45, 1300, 0.34);
      tone(170, 0.45, 0.24, "sawtooth", 38);
      ice(0.18, 0.04);
    });
  },
  /** Our freeze ended: the ice cracks and drips away. */
  thaw(): void {
    safe(() => {
      noiseBurst(0.08, 5200, 0.06, "highpass");
      tone(1700, 0.08, 0.06, "sine", 1150, 0.03);
      tone(1400, 0.08, 0.05, "sine", 950, 0.11);
      tone(1100, 0.1, 0.05, "sine", 760, 0.19);
    });
  },
  /** Our meter filled and sent trouble on its way. */
  send(kind: AttackKind): void {
    safe(() => {
      tone(380, 0.16, 0.08, "sawtooth", 1250);
      if (kind === "fog") noiseBurst(0.3, 1800, 0.08, "bandpass");
      else if (kind === "cave") tone(120, 0.18, 0.1, "square", 70, 0.08);
      else {
        tone(1100, 0.07, 0.07, "square", 1500, 0.1);
        tone(1300, 0.07, 0.06, "square", 1700, 0.18);
      }
    });
  },
  /** Trouble landed on us. */
  hit(kind: AttackKind): void {
    safe(() => {
      if (kind === "fog") {
        // A low wind rolling in.
        noiseBurst(0.7, 520, 0.2);
        tone(260, 0.6, 0.05, "sine", 190);
      } else if (kind === "cave") {
        // A rumble, then pebbles settling.
        noiseBurst(0.4, 480, 0.3);
        tone(85, 0.35, 0.2, "square", 45);
        [0.18, 0.24, 0.33, 0.4].forEach((d, i) => tone(900 + i * 170, 0.025, 0.05, "square", 700, d));
      } else {
        // A caw, twice, and a flutter of wings.
        tone(980, 0.13, 0.12, "sawtooth", 620);
        tone(940, 0.15, 0.11, "sawtooth", 560, 0.18);
        noiseBurst(0.22, 3000, 0.06, "bandpass");
      }
    });
  },
  /** 3, 2, 1. */
  count(): void {
    safe(() => tone(470, 0.11, 0.13, "square"));
  },
  go(): void {
    safe(() => {
      tone(940, 0.26, 0.14, "square");
      tone(1410, 0.2, 0.07, "triangle", 1410, 0.05);
    });
  },
  /** Someone finished: the countdown for everyone else began. */
  hurry(): void {
    safe(() => {
      tone(660, 0.11, 0.12, "square");
      tone(880, 0.11, 0.12, "square", 880, 0.13);
      tone(660, 0.11, 0.12, "square", 660, 0.26);
    });
  },
  /** Each of the countdown's last 5 seconds. */
  tick(): void {
    safe(() => tone(1250, 0.035, 0.07, "square"));
  },
  /** We cleared the board: a bigger fanfare for first. */
  finish(place: number): void {
    safe(() => {
      const notes = place === 1 ? [523, 659, 784, 1047, 1319] : [440, 554, 659, 880];
      notes.forEach((f, i) => tone(f, 0.16, 0.13, "square", f, i * 0.09));
      noiseBurst(0.25, 6000, 0.05, "highpass");
    });
  },
  roundEnd(): void {
    safe(() => {
      tone(392, 0.2, 0.12, "triangle", 392);
      tone(523, 0.3, 0.12, "triangle", 523, 0.18);
    });
  },
  win(): void {
    safe(() => [523, 659, 784, 659, 784, 1047].forEach((f, i) => tone(f, 0.18, 0.14, "square", f, i * 0.11)));
  },
  lose(): void {
    safe(() => [440, 392, 330, 262].forEach((f, i) => tone(f, 0.22, 0.11, "triangle", f * 0.97, i * 0.16)));
  },
};
