// Short Suit's sounds, from the kit's synthesized tones and noise bursts: short and soft, like a
// card on cloth and a pair of shears.
import { noiseBurst, tone } from "@warrick/kit/client/audio";

export const sfx = {
  /** A card laid on the cloth. */
  card(): void {
    noiseBurst(0.07, 3200, 0.07, "bandpass");
    tone(310, 0.05, 0.04, "triangle", 260);
  },
  /** Picking a card up, or putting it back. */
  pick(): void {
    tone(880, 0.03, 0.04, "triangle", 990);
  },
  /** A card that can't be played. */
  nope(): void {
    tone(180, 0.12, 0.07, "triangle", 140);
  },
  /** Your turn: two soft notes. */
  turn(): void {
    tone(587, 0.09, 0.07, "sine");
    tone(784, 0.14, 0.07, "sine", 784, 0.09);
  },
  /** A trick swept off the table. */
  trick(): void {
    noiseBurst(0.22, 1600, 0.06, "lowpass");
  },
  /** Three cards slid across the table. */
  pass(): void {
    for (let i = 0; i < 3; i++) noiseBurst(0.06, 2600, 0.05, "bandpass");
    tone(440, 0.08, 0.05, "triangle", 520);
  },
  /** The first heart of the hand: a falling pluck. */
  hearts(): void {
    tone(660, 0.16, 0.07, "triangle", 520);
    tone(494, 0.22, 0.06, "triangle", 392, 0.11);
  },
  /** The queen of spades hits the table: shears snapping shut and a low note. */
  queen(): void {
    noiseBurst(0.05, 5200, 0.1, "highpass");
    noiseBurst(0.06, 4400, 0.09, "highpass");
    tone(130, 0.5, 0.12, "sawtooth", 82, 0.04);
  },
  /** Someone took every point. */
  moon(): void {
    [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, 0.22, 0.06, "sine", f, i * 0.09));
  },
  handEnd(): void {
    tone(698, 0.18, 0.06, "sine");
    tone(523, 0.3, 0.06, "sine", 523, 0.14);
  },
  win(): void {
    tone(523, 0.14, 0.08, "triangle");
    tone(659, 0.14, 0.08, "triangle", 659, 0.13);
    tone(784, 0.14, 0.08, "triangle", 784, 0.26);
    tone(1047, 0.4, 0.08, "triangle", 1047, 0.39);
  },
  lose(): void {
    tone(392, 0.2, 0.07, "triangle", 370);
    tone(311, 0.45, 0.07, "triangle", 262, 0.18);
  },
};
