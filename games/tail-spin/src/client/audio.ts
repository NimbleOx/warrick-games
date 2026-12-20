// Tail Spin's sound effects, built on the kit's synthesized-sound core (which also does mute).
// Quiet and short: a round with eight snakes has a lot going on.
import { noiseBurst, tone } from "@warrick/kit/client/audio";

export const sfx = {
  /** Your snake ate. */
  eat(): void {
    tone(620, 0.05, 0.05, "square", 940);
  },
  /** A snake crashed; `mine` (it was you) is louder and longer. */
  crash(mine: boolean): void {
    noiseBurst(mine ? 0.4 : 0.18, mine ? 1800 : 1200, mine ? 0.3 : 0.08);
    if (mine) tone(330, 0.35, 0.1, "triangle", 90);
  },
  /** Your snake is back. */
  respawn(): void {
    tone(392, 0.08, 0.07, "square", 392);
    tone(587, 0.12, 0.07, "square", 587, 0.08);
  },
  /** Someone took a pickup; `mine` (you did) gets the little fanfare. */
  pickup(mine: boolean): void {
    if (!mine) {
      tone(880, 0.08, 0.04, "triangle", 660);
      return;
    }
    [659, 784, 1046].forEach((f, i) => tone(f, 0.09, 0.08, "square", f, i * 0.06));
  },
  /** A Snow Cone froze you. */
  frozen(): void {
    tone(1400, 0.25, 0.05, "sine", 500);
  },
  /** Shears cut a tail. */
  cut(): void {
    noiseBurst(0.08, 5000, 0.12, "highpass");
    tone(1600, 0.06, 0.05, "square", 900, 0.04);
  },
  /** You started sprinting. */
  sprint(): void {
    tone(240, 0.16, 0.06, "sawtooth", 720);
  },
  count(): void {
    tone(440, 0.1, 0.09, "square");
  },
  go(): void {
    tone(880, 0.22, 0.1, "square");
  },
  /** The buzzer; `won` (your snake was longest) plays a short tune instead. */
  roundEnd(won: boolean): void {
    if (won) [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.14, 0.09, "square", f, i * 0.1));
    else tone(220, 0.4, 0.1, "square", 180);
  },
};
