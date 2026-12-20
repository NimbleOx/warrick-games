// Depth Charge's sounds, made from the kit's synthesized tones and noise bursts: a sonar room.
import { noiseBurst, tone } from "@warrick/kit/client/audio";

export const sfx = {
  /** Your turn: a sonar ping and its fainter echo. */
  ping(): void {
    tone(1480, 0.5, 0.09, "sine", 1420);
    tone(1480, 0.45, 0.03, "sine", 1420, 0.38);
  },
  /** Picking up, dropping or turning a ship: a soft knock on the hull. */
  knock(): void {
    tone(320, 0.06, 0.1, "triangle", 240);
  },
  /** A new random fleet. */
  shuffle(): void {
    noiseBurst(0.18, 2400, 0.08, "bandpass");
    [440, 554, 659].forEach((f, i) => tone(f, 0.06, 0.05, "triangle", f, i * 0.04));
  },
  /** Locked in. */
  ready(): void {
    tone(660, 0.09, 0.08, "triangle");
    tone(990, 0.16, 0.08, "triangle", 990, 0.08);
  },
  /** The shot leaves: a dull launch. */
  fire(): void {
    tone(180, 0.12, 0.12, "triangle", 90);
  },
  /** A miss: a splash. */
  splash(): void {
    noiseBurst(0.42, 2600, 0.16, "bandpass");
    tone(700, 0.18, 0.04, "sine", 260, 0.04);
  },
  /** A hit: a thud through the water. */
  hit(): void {
    tone(110, 0.32, 0.3, "sine", 48);
    noiseBurst(0.3, 900, 0.22, "lowpass");
  },
  /** A ship goes down: a bigger boom, and a long rumble after it. */
  sunk(): void {
    tone(90, 0.55, 0.34, "sine", 32);
    noiseBurst(0.7, 700, 0.3, "lowpass");
    tone(60, 0.9, 0.14, "triangle", 30, 0.25);
    noiseBurst(0.6, 300, 0.12, "lowpass");
  },
  nope(): void {
    tone(150, 0.14, 0.16, "sawtooth", 110);
  },
  /** Both fleets are in: the battle starts. */
  start(): void {
    [392, 523, 659].forEach((f, i) => tone(f, 0.16, 0.07, "triangle", f, i * 0.1));
  },
  gameOver(win: boolean): void {
    const notes = win ? [523, 659, 784, 1046, 1318] : [392, 370, 349, 262];
    notes.forEach((f, i) => tone(f, win ? 0.2 : 0.3, 0.1, "square", f, i * (win ? 0.12 : 0.18)));
  },
};
