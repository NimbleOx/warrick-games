// Hot Streak's sounds, made from the kit's synthesized tones and noise bursts (the kit's mute
// silences all of them).
import { noiseBurst, tone } from "@warrick/kit/client/audio";

export const sfx = {
  /** Dice clattering across the table. `n` dice. */
  roll(n: number): void {
    for (let i = 0; i < 4 + n; i++) tone(380 + Math.random() * 700, 0.03, 0.07, "square", 260, i * 0.06 + Math.random() * 0.03);
    noiseBurst(0.5, 1800, 0.07, "bandpass");
  },
  /** The dice come to rest. */
  land(): void {
    noiseBurst(0.08, 900, 0.12);
    tone(220, 0.06, 0.08, "triangle", 160);
  },
  /** A die lit up (picked) or put back. */
  pick(on: boolean): void {
    tone(on ? 880 : 620, 0.04, 0.07, "square", on ? 1100 : 500);
  },
  /** Points going on the score: coins up a scale. */
  bank(): void {
    [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.09, 0.1, "square", f, i * 0.06));
  },
  /** Nothing scored: the fire goes out. */
  bust(): void {
    noiseBurst(0.6, 500, 0.35);
    tone(300, 0.6, 0.18, "sawtooth", 70);
  },
  /** All six scored and came back. */
  streak(): void {
    noiseBurst(0.5, 3000, 0.1, "highpass");
    [392, 523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, 0.08, 0.09, "square", f * 1.02, i * 0.05));
  },
  turn(): void {
    tone(587, 0.08, 0.12, "square");
    tone(880, 0.14, 0.12, "square", 880, 0.09);
  },
  /** Someone reached the target. */
  final(): void {
    tone(440, 0.2, 0.14, "sawtooth", 440);
    tone(554, 0.2, 0.14, "sawtooth", 554, 0.18);
    tone(659, 0.4, 0.14, "sawtooth", 659, 0.36);
  },
  win(): void {
    [523, 659, 784, 1047].forEach((f, i) => tone(f, i === 3 ? 0.4 : 0.12, 0.14, "square", f, i * 0.12));
  },
  click(): void {
    tone(1200, 0.03, 0.05, "square");
  },
};
